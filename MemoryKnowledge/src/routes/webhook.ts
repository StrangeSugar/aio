/**
 * Webhook Routes —— 接收 GitLab Webhook，按推送自动同步 code-graph。
 *
 *   POST /webhook/gitlab/:codeGraphId
 *
 * 地址里带 code_graph_id（每个仓库在面板详情页复制自己的地址），所以不需要
 * 按仓库地址反查，也不会认错仓库。鉴权靠每仓库独立的 Secret Token：
 * 请求头 `X-Gitlab-Token` 与 `knowledge_code_graph.webhook_secret` 恒定时间比较；
 * 未配置 token 的仓库一律 403（默认关闭）。
 *
 * GitLab 只看 2xx：非 2xx 会重试并最终自动禁用 webhook，所以"分支不匹配 /
 * 已是最新 / 不支持的事件"都返回 200 + ignored，只有鉴权与 payload 错误才 4xx。
 *
 * 路由挂载时无 prefix，由 server.ts 统一加 /v3。
 */

import { Hono } from "hono";

import type { CodeGraphService, IKnowledgeStore } from "../store/index.js";
import { isValidIdSegment, wrapError, wrapOk } from "../api-helpers.js";
import { parseGitLabEvent, verifyGitLabToken } from "../webhook/gitlab-event.js";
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
}

export function createWebhookRoutes(deps: WebhookRouteDeps): Hono {
  const app = new Hono();
  const dispatcher = new DeferredSyncDispatcher(deps.cgService);

  app.post("/webhook/gitlab/:codeGraphId", async (c) => {
    const codeGraphId = c.req.param("codeGraphId");
    if (!isValidIdSegment(codeGraphId)) {
      return c.json(wrapError(400, "invalid code_graph_id"), 400);
    }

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

    // webhook 没有租户上下文，只能按全局主键查（token 校验在下一行）
    const row = deps.store.getCodeGraphByGlobalId(codeGraphId);
    if (!row) return c.json(wrapError(404, "code graph not found"), 404);

    if (!row.webhook_secret) {
      log.warn(`[webhook] ${codeGraphId} rejected: webhook secret is not configured`);
      return c.json(
        wrapError(403, "webhook is not configured for this code graph; set a secret token first"),
        403,
      );
    }
    if (!verifyGitLabToken(c.req.header("X-Gitlab-Token"), row.webhook_secret)) {
      log.warn(`[webhook] ${codeGraphId} rejected: invalid X-Gitlab-Token`);
      return c.json(wrapError(403, "invalid gitlab token"), 403);
    }

    const event = parseGitLabEvent(c.req.header("X-Gitlab-Event"), payload);
    if (event.kind === "ignore") {
      log.info(`[webhook] ${codeGraphId} ignored: ${event.reason}`);
      return c.json(wrapOk({ synced: false, ignored: true, reason: event.reason }));
    }

    // 只有注册分支的推送才触发重建（GitLab 项目里往往还有大量其它分支）
    if (event.branch !== row.branch) {
      log.debug(`[webhook] ${codeGraphId} branch mismatch: push=${event.branch} registered=${row.branch}`);
      return c.json(
        wrapOk({
          synced: false,
          ignored: true,
          reason: "branch mismatch",
          expected_branch: row.branch,
          received_branch: event.branch,
        }),
      );
    }

    const shortSha = event.commit ? event.commit.slice(0, SHORT_SHA_LEN) : null;
    if (shortSha && row.commit_hash && shortSha === row.commit_hash) {
      log.info(`[webhook] ${codeGraphId} already up to date at ${shortSha}`);
      return c.json(wrapOk({ synced: false, ignored: true, reason: "up-to-date", commit_hash: shortSha }));
    }

    const reason = `webhook:gitlab ${shortSha ?? event.branch}`;
    const result = dispatcher.trigger(
      { service_id: row.service_id, team_id: row.team_id, code_graph_id: row.code_graph_id },
      reason,
    );
    if (result === "not_found") {
      return c.json(wrapError(404, "code graph not found"), 404);
    }

    log.info(
      `[webhook] ${codeGraphId} ${result} (event=${event.kind} branch=${event.branch} commit=${shortSha ?? "n/a"})`,
    );
    return c.json(
      wrapOk({
        synced: true,
        deferred: result === "deferred",
        code_graph_id: codeGraphId,
        branch: event.branch,
        commit_hash: shortSha,
      }),
      202,
    );
  });

  return app;
}
