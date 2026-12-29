import { describe, expect, it } from "vitest";

import { createCodeGraphRoutes } from "./code-graph.js";
import type { CreateCodeGraphParams, CodeGraphRow } from "../store/index.js";

function makeRow(description: string | null): CodeGraphRow {
  return {
    code_graph_id: "cg_test",
    service_id: "default",
    team_id: "team-1",
    repo_name: "",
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
    status: "pending",
    internal_status: null,
    sync_error: null,
    stats_json: null,
    service_url: null,
    description,
    summary: null,
    version: 0,
    last_sync_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
  };
}

function buildApp(captured: CreateCodeGraphParams[]) {
  const cgService = {
    create: (params: CreateCodeGraphParams) => {
      captured.push(params);
      return { row: makeRow(params.description ?? null), existed: false };
    },
  };
  return createCodeGraphRoutes({
    cgService: cgService as never,
    instancePool: { get: () => undefined } as never,
    publicBaseUrl: "",
  });
}

async function postCreate(app: ReturnType<typeof buildApp>, body: Record<string, unknown>) {
  return app.request("/create", {
    method: "POST",
    headers: { "x-tdai-service-id": "default", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /code-graph/create", () => {
  it("接受并去除首尾空白的 description，响应返回该字段", async () => {
    const captured: CreateCodeGraphParams[] = [];
    const res = await postCreate(buildApp(captured), {
      team_id: "team-1",
      repo_url: "https://gitlab.example.com/group/repo.git",
      branch: "main",
      description: "  仓库说明  ",
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { data: { description: string | null } };
    expect(json.data.description).toBe("仓库说明");
    expect(captured[0].description).toBe("仓库说明");
  });

  it("description 超过 500 字时返回 400", async () => {
    const captured: CreateCodeGraphParams[] = [];
    const res = await postCreate(buildApp(captured), {
      team_id: "team-1",
      repo_url: "https://gitlab.example.com/group/repo.git",
      branch: "main",
      description: "x".repeat(501),
    });
    expect(res.status).toBe(400);
    expect(captured).toHaveLength(0);
  });
});
