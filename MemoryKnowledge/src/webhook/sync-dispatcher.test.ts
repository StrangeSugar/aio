/**
 * DeferredSyncDispatcher 单测：验证"构建中再次推送"不会丢同步。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeferredSyncDispatcher, type WebhookSyncService } from "./sync-dispatcher.js";
import type { CodeGraphRow } from "../store/types.js";

const TARGET = { service_id: "default", team_id: "team-1", code_graph_id: "cg_test" };

function makeRow(status: CodeGraphRow["status"]): CodeGraphRow {
  return {
    code_graph_id: TARGET.code_graph_id,
    service_id: TARGET.service_id,
    team_id: TARGET.team_id,
    repo_name: "group/repo",
    repo_url: "https://gitlab.example.com/group/repo.git",
    branch: "main",
    commit_hash: null,
    owner_user_id: null,
    user_id: null,
    agent_id: null,
    task_id: null,
    visibility: "team",
    status,
    internal_status: null,
    sync_error: null,
    stats_json: null,
    service_url: null,
    description: null,
    summary: null,
    version: 0,
    last_sync_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
  };
}

function makeService(overrides: Partial<WebhookSyncService>) {
  const service: WebhookSyncService = {
    sync: vi.fn(() => ({ kind: "ok", row: makeRow("pending") })) as unknown as WebhookSyncService["sync"],
    onIdle: vi.fn(async () => {}),
    getById: vi.fn(() => makeRow("ready")),
    ...overrides,
  };
  return service;
}

describe("DeferredSyncDispatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("空闲时直接入队，不进入等待", () => {
    const svc = makeService({});
    const d = new DeferredSyncDispatcher(svc);

    expect(d.trigger(TARGET, "webhook:gitlab abc")).toBe("queued");
    expect(svc.sync).toHaveBeenCalledTimes(1);
    expect(svc.sync).toHaveBeenCalledWith("default", "team-1", "cg_test", undefined, "webhook:gitlab abc");
    expect(d.pendingCount).toBe(0);
  });

  it("busy 时合并多次触发，并在当前构建结束后补一次同步", async () => {
    const sync = vi
      .fn()
      .mockReturnValueOnce({ kind: "busy", status: "processing", step: "indexing" })
      .mockReturnValue({ kind: "ok", row: makeRow("pending") });
    const svc = makeService({ sync: sync as unknown as WebhookSyncService["sync"] });
    const d = new DeferredSyncDispatcher(svc, { retryDelayMs: 1000 });

    expect(d.trigger(TARGET, "webhook:gitlab aaa")).toBe("deferred");
    expect(d.pendingCount).toBe(1);

    // 构建期间的第二次推送只做合并，不会重复调用 sync
    expect(d.trigger(TARGET, "webhook:gitlab bbb")).toBe("deferred");
    expect(sync).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(0);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(d.pendingCount).toBe(0);
  });

  it("补同步时发现资产已被删除则退出", async () => {
    const sync = vi.fn().mockReturnValue({ kind: "busy", status: "pending", step: null });
    const svc = makeService({
      sync: sync as unknown as WebhookSyncService["sync"],
      getById: vi.fn(() => null),
    });
    const d = new DeferredSyncDispatcher(svc);

    expect(d.trigger(TARGET, "webhook:gitlab aaa")).toBe("deferred");
    await vi.advanceTimersByTimeAsync(0);

    expect(sync).toHaveBeenCalledTimes(1);
    expect(d.pendingCount).toBe(0);
  });

  it("资产不存在时返回 not_found", () => {
    const svc = makeService({
      sync: vi.fn(() => ({ kind: "not_found" })) as unknown as WebhookSyncService["sync"],
    });
    const d = new DeferredSyncDispatcher(svc);

    expect(d.trigger(TARGET, "webhook:gitlab aaa")).toBe("not_found");
    expect(d.pendingCount).toBe(0);
  });
});
