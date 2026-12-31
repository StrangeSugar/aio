/**
 * Webhook Routes —— 接收 GitLab Webhook，按推送自动同步匹配仓库的 code-graph。
 *
 *   POST /webhook/gitlab
 *
 * 所有仓库共用同一个地址与同一个固定 Secret Token（环境变量
 * `GITLAB_WEBHOOK_TOKEN`），请求头 `X-Gitlab-Token` 与它恒定时间比较；
 * 未配置 token 时一律 403（fail closed）。
 *
 * 仓库匹配：从 payload 的 `project.git_http_url`（回退 http_url / web_url）
 * 提取仓库地址，归一化后与所有团队/实例的未删除 code_graph 记录比较；
 * 只同步 `repo_url 匹配 + branch 严格相等` 的记录（同一仓库同一分支被多个
 * 团队注册时全部同步，其它分支不触发）。
 *
 * GitLab 只看 2xx：非 2xx 会重试并最终自动禁用 webhook，所以"未注册仓库 /
 * 分支不匹配 / 已是最新 / 不支持的事件"都返回 200 + ignored，只有鉴权与
 * payload 错误才 4xx。
 *
 * 路由挂载时无 prefix，由 server.ts 统一加 /v3。
 */

import { Hono } from "hono";

import type { CodeGraphService, IKnowledgeStore } from "../store/index.js";
import { wrapError, wrapOk } from "../api-helpers.js";
import {
  extractGitLabRepoUrl,
  normalizeRepoUrl,
  parseGitLabEvent,
  repoUrlCandidates,
  verifyGitLabToken,
} from "../webhook/gitlab-event.js";
import { DeferredSyncDispatcher } from "../webhook/sync-dispatcher.js";
import { createLogger } from "../logger.js";

const log = createLogger("webhook");

/** 单个 webhook 请求体上限（push payload 含 commits 数组，正常远小于此值）。 */
const MAX_BODY_BYTES = 1024 * 1024;

/** commit_hash 在 CodeGraphService 里是 12 位短 SHA（见 GitSourceFetcher.headCommit）。 */
const SHORT_SHA_LEN = 12;

export interface WebhookRouteDeps {
  store: IKnowledgeStore;
  cgService: CodeGraphService;
  /** 固定的 GitLab Webhook Secret Token；空串表示未配置，所有请求 403。 */
  token: string;
}

interface SyncResultItem {
  code_graph_id: string;
  team_id: string;
  branch: string;
  action: "queued" | "deferred" | "ignored";
  reason?: string;
}

export function createWebhookRoutes(deps: WebhookRouteDeps): Hono {
  const app = new Hono();
  const dispatcher = new DeferredSyncDispatcher(deps.cgService);

  app.post("/webhook/gitlab", async (c) => {
    const contentLength = Number(c.req.header("content-length") ?? "");
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return c.json(wrapError(413, "payload too large"), 413);
    }

    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json(wrapError(400, "invalid JSON body"), 400);
    }

    if (!deps.token) {
      log.warn("[webhook] rejected: GITLAB_WEBHOOK_TOKEN is not configured");
      return c.json(wrapError(403, "webhook token is not configured"), 403);
    }
    if (!verifyGitLabToken(c.req.header("X-Gitlab-Token"), deps.token)) {
      log.warn("[webhook] rejected: invalid X-Gitlab-Token");
      return c.json(wrapError(403, "invalid gitlab token"), 403);
    }

    const event = parseGitLabEvent(c.req.header("X-Gitlab-Event"), payload);
    if (event.kind === "ignore") {
      log.info(`[webhook] ignored: ${event.reason}`);
      return c.json(wrapOk({ synced: false, ignored: true, reason: event.reason }));
    }

    const repoUrlRaw = extractGitLabRepoUrl(payload);
    if (!repoUrlRaw) {
      log.info(`[webhook] ignored: repo url missing in payload (branch=${event.branch})`);
      return c.json(wrapOk({ synced: false, ignored: true, reason: "repo url missing in payload" }));
    }
    const repoUrl = normalizeRepoUrl(repoUrlRaw);
    const rows = deps.store
      .listCodeGraphsByRepoUrlCandidates(repoUrlCandidates(repoUrlRaw))
      .filter((row) => normalizeRepoUrl(row.repo_url) === repoUrl);

    if (rows.length === 0) {
      log.info(`[webhook] ignored: no registered repository for ${repoUrl}`);
      return c.json(
        wrapOk({ synced: false, ignored: true, reason: "no registered repository", repo_url: repoUrl }),
      );
    }

    const branchRows = rows.filter((row) => row.branch === event.branch);
    if (branchRows.length === 0) {
      log.debug(
        `[webhook] branch mismatch: repo=${repoUrl} push=${event.branch} registered=${rows.map((r) => r.branch).join(",")}`,
      );
      return c.json(
        wrapOk({
          synced: false,
          ignored: true,
          reason: "branch mismatch",
          repo_url: repoUrl,
          received_branch: event.branch,
          registered_branches: [...new Set(rows.map((r) => r.branch))],
        }),
      );
    }

    const shortSha = event.commit ? event.commit.slice(0, SHORT_SHA_LEN) : null;
    const reason = `webhook:gitlab ${shortSha ?? event.branch}`;
    const results: SyncResultItem[] = [];
    let syncedCount = 0;
    let deferredCount = 0;

    for (const row of branchRows) {
      const base = { code_graph_id: row.code_graph_id, team_id: row.team_id, branch: row.branch };
      if (shortSha && row.commit_hash && shortSha === row.commit_hash) {
        results.push({ ...base, action: "ignored", reason: "up-to-date" });
        continue;
      }
      const result = dispatcher.trigger(
        { service_id: row.service_id, team_id: row.team_id, code_graph_id: row.code_graph_id },
        reason,
      );
      if (result === "not_found") {
        results.push({ ...base, action: "ignored", reason: "not found" });
        continue;
      }
      syncedCount++;
      if (result === "deferred") deferredCount++;
      results.push({ ...base, action: result });
    }

    if (syncedCount === 0) {
      const allUpToDate = results.every((r) => r.reason === "up-to-date");
      log.info(`[webhook] nothing to sync for ${repoUrl} branch=${event.branch} commit=${shortSha ?? "n/a"}`);
      return c.json(
        wrapOk({
          synced: false,
          ignored: true,
          reason: allUpToDate ? "up-to-date" : "no matching code graph",
          repo_url: repoUrl,
          branch: event.branch,
          commit_hash: shortSha,
          results,
        }),
      );
    }

    log.info(
      `[webhook] synced ${syncedCount}/${branchRows.length} code graph(s) repo=${repoUrl} branch=${event.branch} commit=${shortSha ?? "n/a"} deferred=${deferredCount}`,
    );
    return c.json(
      wrapOk({
        synced: true,
        deferred: deferredCount > 0,
        repo_url: repoUrl,
        branch: event.branch,
        commit_hash: shortSha,
        results,
      }),
      202,
    );
  });

  return app;
}
