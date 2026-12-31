/**
 * Webhook 路由单测 —— 固定 Token + 按仓库地址/分支跨团队分流，不触网、不落盘。
 */

import { describe, expect, it, vi } from "vitest";

import { createWebhookRoutes } from "./webhook.js";
import type { IKnowledgeStore, CodeGraphRow } from "../store/index.js";
import type { CodeGraphService } from "../store/index.js";

const CG_ID = "cg_test123";
const TOKEN = "s3cret-token";
const SHA = "1234567890abcdef1234567890abcdef12345678";
const REPO_URL = "https://gitlab.example.com/group/repo.git";

function makeRow(overrides: Partial<CodeGraphRow> = {}): CodeGraphRow {
  return {
    code_graph_id: CG_ID,
    service_id: "default",
    team_id: "team-1",
    repo_name: "group/repo",
    repo_url: REPO_URL,
    branch: "main",
    commit_hash: null,
    owner_user_id: null,
    user_id: null,
    agent_id: null,
    task_id: null,
    visibility: "team",
    status: "ready",
    internal_status: null,
    sync_error: null,
    stats_json: null,
    service_url: null,
    description: null,
    summary: null,
    version: 1,
    last_sync_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    ...overrides,
  };
}

function buildApp(
  rows: CodeGraphRow[] | null,
  opts: {
    token?: string;
    syncResult?: unknown;
    getByIdRow?: CodeGraphRow | null;
  } = {},
) {
  const sync = vi.fn(() => opts.syncResult ?? { kind: "ok", row: makeRow() });
  const listByRepo = vi.fn(() => rows ?? []);
  const store = {
    listCodeGraphsByRepoUrlCandidates: listByRepo,
  } as unknown as IKnowledgeStore;
  const cgService = {
    sync,
    onIdle: vi.fn(async () => {}),
    getById: vi.fn(() => (opts.getByIdRow === undefined ? rows?.[0] ?? null : opts.getByIdRow)),
  } as unknown as CodeGraphService;
  const app = createWebhookRoutes({
    store,
    cgService,
    token: opts.token === undefined ? TOKEN : opts.token,
  });
  return { app, sync, listByRepo };
}

function pushBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    object_kind: "push",
    ref: "refs/heads/main",
    after: SHA,
    checkout_sha: SHA,
    project: { git_http_url: REPO_URL },
    ...overrides,
  });
}

function post(
  app: ReturnType<typeof buildApp>["app"],
  body: string,
  headers: Record<string, string> = { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN },
) {
  return app.request("/webhook/gitlab", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
}

async function readData(res: Response): Promise<Record<string, any>> {
  const json = (await res.json()) as { data: Record<string, any> };
  return json.data;
}

describe("POST /webhook/gitlab", () => {
  it("未配置全局 token 时一律 403", async () => {
    const { app, sync } = buildApp([makeRow()], { token: "" });
    const res = await post(app, pushBody());
    expect(res.status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });

  it("token 缺失或不匹配返回 403", async () => {
    const { app, sync } = buildApp([makeRow()]);
    const missing = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook" });
    const wrong = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": "wrong" });
    expect(missing.status).toBe(403);
    expect(wrong.status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });

  it("未注册的仓库返回 200 ignored", async () => {
    const { app, sync } = buildApp([]);
    const res = await post(app, pushBody());
    expect(res.status).toBe(200);
    expect(await readData(res)).toMatchObject({
      synced: false,
      ignored: true,
      reason: "no registered repository",
      repo_url: "https://gitlab.example.com/group/repo",
    });
    expect(sync).not.toHaveBeenCalled();
  });

  it("payload 缺少仓库地址时返回 200 ignored", async () => {
    const { app, sync } = buildApp([makeRow()]);
    const res = await post(app, pushBody({ project: {} }));
    expect(res.status).toBe(200);
    expect(await readData(res)).toMatchObject({ synced: false, ignored: true, reason: "repo url missing in payload" });
    expect(sync).not.toHaveBeenCalled();
  });

  it("正常 push 触发同步并返回 202", async () => {
    const { app, sync } = buildApp([makeRow()]);
    const res = await post(app, pushBody());
    expect(res.status).toBe(202);
    expect(await readData(res)).toMatchObject({
      synced: true,
      deferred: false,
      repo_url: "https://gitlab.example.com/group/repo",
      branch: "main",
      commit_hash: SHA.slice(0, 12),
    });
    expect(sync).toHaveBeenCalledWith("default", "team-1", CG_ID, undefined, `webhook:gitlab ${SHA.slice(0, 12)}`);
  });

  it("同一仓库多团队同分支全部同步，不同分支的记录不触发", async () => {
    const rows = [
      makeRow({ code_graph_id: "cg_a", team_id: "team-1", branch: "main" }),
      makeRow({ code_graph_id: "cg_b", team_id: "team-2", branch: "main" }),
      makeRow({ code_graph_id: "cg_c", team_id: "team-3", branch: "develop/1.1.0" }),
    ];
    const { app, sync } = buildApp(rows);
    const res = await post(app, pushBody());
    expect(res.status).toBe(202);
    const data = await readData(res);
    expect(data.results).toHaveLength(2);
    expect(data.results.map((r: any) => [r.code_graph_id, r.action])).toEqual([
      ["cg_a", "queued"],
      ["cg_b", "queued"],
    ]);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledWith("default", "team-1", "cg_a", undefined, expect.any(String));
    expect(sync).toHaveBeenCalledWith("default", "team-2", "cg_b", undefined, expect.any(String));
    expect(sync).not.toHaveBeenCalledWith("default", "team-3", "cg_c", undefined, expect.any(String));
  });

  it("仓库地址按归一化比较（忽略大小写 / `.git` / 末尾斜杠）", async () => {
    const { app, sync } = buildApp([makeRow({ repo_url: "https://GitLab.Example.com/group/repo" })]);
    const res = await post(
      app,
      pushBody({ project: { git_http_url: "https://gitlab.example.com/group/repo.git" } }),
    );
    expect(res.status).toBe(202);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("非注册分支的 push 返回 200 ignored", async () => {
    const { app, sync } = buildApp([makeRow()]);
    const res = await post(app, pushBody({ ref: "refs/heads/feature/x" }));
    expect(res.status).toBe(200);
    expect(await readData(res)).toMatchObject({
      synced: false,
      ignored: true,
      reason: "branch mismatch",
      received_branch: "feature/x",
      registered_branches: ["main"],
    });
    expect(sync).not.toHaveBeenCalled();
  });

  it("commit 已是最新时不再重建", async () => {
    const { app, sync } = buildApp([makeRow({ commit_hash: SHA.slice(0, 12) })]);
    const res = await post(app, pushBody());
    expect(res.status).toBe(200);
    expect(await readData(res)).toMatchObject({ synced: false, ignored: true, reason: "up-to-date" });
    expect(sync).not.toHaveBeenCalled();
  });

  it("Merge Request 合并事件按 target_branch 匹配", async () => {
    const { app, sync } = buildApp([makeRow({ branch: "release/1.0" })]);
    const body = JSON.stringify({
      object_kind: "merge_request",
      project: { web_url: "https://gitlab.example.com/group/repo" },
      object_attributes: {
        action: "merge",
        state: "merged",
        target_branch: "release/1.0",
        merge_commit_sha: SHA,
      },
    });
    const res = await post(app, body, { "X-Gitlab-Event": "Merge Request Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(202);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("tag push 返回 200 ignored", async () => {
    const { app, sync } = buildApp([makeRow()]);
    const res = await post(app, pushBody({ ref: "refs/tags/v1" }));
    expect(res.status).toBe(200);
    expect(sync).not.toHaveBeenCalled();
  });

  it("构建中（busy）返回 202 且标记 deferred", async () => {
    // getById 返回 null：让后台补同步协程立即退出，测试不留悬挂 timer
    const { app } = buildApp([makeRow()], {
      syncResult: { kind: "busy", status: "processing", step: "indexing" },
      getByIdRow: null,
    });
    const res = await post(app, pushBody());
    expect(res.status).toBe(202);
    expect(await readData(res)).toMatchObject({ synced: true, deferred: true });
  });

  it("非法 JSON 返回 400", async () => {
    const { app } = buildApp([makeRow()]);
    const res = await post(app, "{not json");
    expect(res.status).toBe(400);
  });

  it("旧地址 /webhook/gitlab/:codeGraphId 返回 404", async () => {
    const { app } = buildApp([makeRow()]);
    const res = await app.request(`/webhook/gitlab/${CG_ID}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN },
      body: pushBody(),
    });
    expect(res.status).toBe(404);
  });
});
