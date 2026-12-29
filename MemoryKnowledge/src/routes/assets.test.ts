import { describe, expect, it } from "vitest";

import { createAssetsRoutes } from "./assets.js";
import type { CodeGraphRow } from "../store/index.js";

function makeCodeGraphRow(overrides: Partial<CodeGraphRow> = {}): CodeGraphRow {
  return {
    code_graph_id: "cg_test",
    service_id: "default",
    team_id: "team-1",
    repo_name: "group/repo",
    repo_url: "https://gitlab.example.com/group/repo.git",
    branch: "main",
    username: null,
    password: null,
    webhook_secret: null,
    last_commit_json: null,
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
    description: "仓库说明",
    summary: null,
    version: 1,
    last_sync_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    ...overrides,
  };
}

function buildApp(cgRow: CodeGraphRow) {
  const wikiService = { list: () => [] };
  const cgService = { list: () => [cgRow] };
  return createAssetsRoutes({
    wikiService: wikiService as never,
    cgService: cgService as never,
  });
}

async function listAssets(cgRow: CodeGraphRow) {
  const app = buildApp(cgRow);
  const res = await app.request("/assets/list", {
    method: "POST",
    headers: { "x-tdai-service-id": "default", "content-type": "application/json" },
    body: JSON.stringify({ team_id: "team-1", kind: "code_graph" }),
  });
  const json = (await res.json()) as { data: { items: Array<Record<string, unknown>> } };
  return json.data.items[0];
}

describe("POST /assets/list", () => {
  it("返回代码图谱的用户填写的仓库说明", async () => {
    const item = await listAssets(makeCodeGraphRow());
    expect(item.description).toBe("仓库说明");
  });

  it("未填写说明时回退到自动 summary", async () => {
    const item = await listAssets(makeCodeGraphRow({ description: null, summary: "自动摘要" }));
    expect(item.description).toBe("自动摘要");
  });
});
