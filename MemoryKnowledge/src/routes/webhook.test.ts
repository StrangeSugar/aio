/**
 * Webhook 路由单测 —— 用假 store / cgService 验证分流与鉴权，不触网、不落盘。
 */

import { describe, expect, it, vi } from "vitest";

import { createWebhookRoutes } from "./webhook.js";
import type { IKnowledgeStore, CodeGraphRow } from "../store/index.js";
import type { CodeGraphService } from "../store/index.js";

const CG_ID = "cg_test123";
const TOKEN = "s3cret-token";
const SHA = "1234567890abcdef1234567890abcdef12345678";

function makeRow(overrides: Partial<CodeGraphRow> = {}): CodeGraphRow {
  return {
    code_graph_id: CG_ID,
    service_id: "default",
    team_id: "team-1",
    repo_name: "group/repo",
    repo_url: "https://gitlab.example.com/group/repo.git",
    branch: "main",
    webhook_secret: TOKEN,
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
  row: CodeGraphRow | null,
  syncResult: unknown = { kind: "ok", row: makeRow() },
  getByIdRow: CodeGraphRow | null = row,
) {
  const sync = vi.fn(() => syncResult);
  const store = {
    getCodeGraphByGlobalId: vi.fn(() => row),
  } as unknown as IKnowledgeStore;
  const cgService = {
    sync,
    onIdle: vi.fn(async () => {}),
    getById: vi.fn(() => getByIdRow),
  } as unknown as CodeGraphService;
  const app = createWebhookRoutes({ store, cgService });
  return { app, sync };
}

function pushBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    object_kind: "push",
    ref: "refs/heads/main",
    after: SHA,
    checkout_sha: SHA,
    ...overrides,
  });
}

function post(app: ReturnType<typeof buildApp>["app"], body: string, headers: Record<string, string>) {
  return app.request(`/webhook/gitlab/${CG_ID}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
}

describe("POST /webhook/gitlab/:codeGraphId", () => {
  it("未知 code_graph_id 返回 404", async () => {
    const { app } = buildApp(null);
    const res = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(404);
  });

  it("未配置 token 的仓库一律 403", async () => {
    const { app, sync } = buildApp(makeRow({ webhook_secret: null }));
    const res = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });

  it("token 不匹配返回 403", async () => {
    const { app, sync } = buildApp(makeRow());
    const res = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": "wrong" });
    expect(res.status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });

  it("正常 push 触发同步并返回 202", async () => {
    const { app, sync } = buildApp(makeRow());
    const res = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(202);
    const json = (await res.json()) as { data: Record<string, unknown> };
    expect(json.data).toMatchObject({ synced: true, deferred: false, commit_hash: SHA.slice(0, 12) });
    expect(sync).toHaveBeenCalledWith("default", "team-1", CG_ID, undefined, `webhook:gitlab ${SHA.slice(0, 12)}`);
  });

  it("非注册分支的 push 返回 200 ignored", async () => {
    const { app, sync } = buildApp(makeRow());
    const res = await post(app, pushBody({ ref: "refs/heads/feature/x" }), {
      "X-Gitlab-Event": "Push Hook",
      "X-Gitlab-Token": TOKEN,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Record<string, unknown> };
    expect(json.data).toMatchObject({ synced: false, reason: "branch mismatch" });
    expect(sync).not.toHaveBeenCalled();
  });

  it("commit 已是最新时不再重建", async () => {
    const { app, sync } = buildApp(makeRow({ commit_hash: SHA.slice(0, 12) }));
    const res = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: Record<string, unknown> };
    expect(json.data).toMatchObject({ synced: false, reason: "up-to-date" });
    expect(sync).not.toHaveBeenCalled();
  });

  it("tag push 返回 200 ignored", async () => {
    const { app, sync } = buildApp(makeRow());
    const res = await post(app, pushBody({ ref: "refs/tags/v1" }), {
      "X-Gitlab-Event": "Push Hook",
      "X-Gitlab-Token": TOKEN,
    });
    expect(res.status).toBe(200);
    expect(sync).not.toHaveBeenCalled();
  });

  it("构建中（busy）返回 202 且标记 deferred", async () => {
    // getById 返回 null：让后台补同步协程立即退出，测试不留悬挂 timer
    const { app } = buildApp(makeRow(), { kind: "busy", status: "processing", step: "indexing" }, null);
    const res = await post(app, pushBody(), { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(202);
    const json = (await res.json()) as { data: Record<string, unknown> };
    expect(json.data).toMatchObject({ synced: true, deferred: true });
  });

  it("非法 JSON 返回 400", async () => {
    const { app } = buildApp(makeRow());
    const res = await post(app, "{not json", { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": TOKEN });
    expect(res.status).toBe(400);
  });
});
