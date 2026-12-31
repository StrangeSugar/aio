/**
 * parseGitLabEvent / verifyGitLabToken 单测。
 *
 * 覆盖 webhook 路由分流的四种结局：正常 push / 需要忽略 / 不支持 / 鉴权失败。
 */

import { describe, expect, it } from "vitest";

import {
  extractGitLabRepoUrl,
  normalizeRepoUrl,
  parseGitLabEvent,
  repoUrlCandidates,
  verifyGitLabToken,
} from "./gitlab-event.js";

const SHA = "1234567890abcdef1234567890abcdef12345678";

function pushPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    object_kind: "push",
    ref: "refs/heads/main",
    after: SHA,
    checkout_sha: SHA,
    project: { git_http_url: "https://gitlab.example.com/group/repo.git" },
    commits: [],
    ...overrides,
  };
}

describe("parseGitLabEvent", () => {
  it("解析 Push Hook 的分支与新提交", () => {
    const ev = parseGitLabEvent("Push Hook", pushPayload());
    expect(ev).toEqual({ kind: "push", branch: "main", commit: SHA });
  });

  it("支持带斜杠的分支名", () => {
    const ev = parseGitLabEvent("Push Hook", pushPayload({ ref: "refs/heads/feature/login" }));
    expect(ev).toEqual({ kind: "push", branch: "feature/login", commit: SHA });
  });

  it("checkout_sha 缺失时回退 after", () => {
    const ev = parseGitLabEvent("Push Hook", pushPayload({ checkout_sha: null }));
    expect(ev).toEqual({ kind: "push", branch: "main", commit: SHA });
  });

  it("tag push 忽略（refs/tags/*）", () => {
    const ev = parseGitLabEvent("Push Hook", pushPayload({ ref: "refs/tags/v1.0.0" }));
    expect(ev.kind).toBe("ignore");
  });

  it("删除分支（after 全 0）忽略", () => {
    const ev = parseGitLabEvent("Push Hook", pushPayload({ after: "0".repeat(40), checkout_sha: null }));
    expect(ev).toEqual({ kind: "ignore", reason: "branch deleted" });
  });

  it("Merge Request Hook 仅在合并完成时触发", () => {
    const merged = parseGitLabEvent("Merge Request Hook", {
      object_kind: "merge_request",
      object_attributes: {
        action: "merge",
        state: "merged",
        target_branch: "main",
        merge_commit_sha: SHA,
      },
    });
    expect(merged).toEqual({ kind: "merge_request", branch: "main", commit: SHA });

    const opened = parseGitLabEvent("Merge Request Hook", {
      object_kind: "merge_request",
      object_attributes: { action: "open", state: "opened", target_branch: "main" },
    });
    expect(opened.kind).toBe("ignore");
  });

  it("未知事件忽略", () => {
    const ev = parseGitLabEvent("Pipeline Hook", { object_kind: "pipeline" });
    expect(ev.kind).toBe("ignore");
  });

  it("header 缺失时回退 object_kind", () => {
    const ev = parseGitLabEvent(undefined, pushPayload());
    expect(ev).toEqual({ kind: "push", branch: "main", commit: SHA });
  });

  it("非对象 payload 忽略", () => {
    expect(parseGitLabEvent("Push Hook", null).kind).toBe("ignore");
    expect(parseGitLabEvent("Push Hook", "oops").kind).toBe("ignore");
  });
});

describe("extractGitLabRepoUrl", () => {
  it("优先取 project.git_http_url", () => {
    expect(
      extractGitLabRepoUrl({
        project: {
          git_http_url: "https://gitlab.example.com/group/repo.git",
          web_url: "https://gitlab.example.com/group/repo",
        },
      }),
    ).toBe("https://gitlab.example.com/group/repo.git");
  });

  it("回退 http_url / web_url", () => {
    expect(extractGitLabRepoUrl({ project: { http_url: "https://g.example.com/a.git" } })).toBe(
      "https://g.example.com/a.git",
    );
    expect(extractGitLabRepoUrl({ project: { web_url: "https://g.example.com/a" } })).toBe(
      "https://g.example.com/a",
    );
  });

  it("缺失或非对象返回 null", () => {
    expect(extractGitLabRepoUrl({})).toBeNull();
    expect(extractGitLabRepoUrl({ project: {} })).toBeNull();
    expect(extractGitLabRepoUrl(null)).toBeNull();
  });
});

describe("normalizeRepoUrl / repoUrlCandidates", () => {
  it("忽略协议主机大小写、默认端口、末尾斜杠与 .git 后缀", () => {
    expect(normalizeRepoUrl("HTTPS://GitLab.Example.com:443/Group/Repo.git/")).toBe(
      "https://gitlab.example.com/Group/Repo",
    );
    expect(normalizeRepoUrl("https://gitlab.example.com/group/repo")).toBe(
      "https://gitlab.example.com/group/repo",
    );
  });

  it("候选集包含带/不带 .git 的形式", () => {
    const candidates = repoUrlCandidates("https://gitlab.example.com/group/repo.git");
    expect(candidates).toContain("https://gitlab.example.com/group/repo.git");
    expect(candidates).toContain("https://gitlab.example.com/group/repo");
  });
});

describe("verifyGitLabToken", () => {
  it("token 一致时通过", () => {
    expect(verifyGitLabToken("s3cret-token", "s3cret-token")).toBe(true);
  });

  it("token 不一致 / 长度不同 / 缺失时拒绝", () => {
    expect(verifyGitLabToken("wrong-token", "s3cret-token")).toBe(false);
    expect(verifyGitLabToken("short", "s3cret-token")).toBe(false);
    expect(verifyGitLabToken(undefined, "s3cret-token")).toBe(false);
    expect(verifyGitLabToken("", "s3cret-token")).toBe(false);
  });

  it("未配置 token 时一律拒绝（webhook 默认关闭）", () => {
    expect(verifyGitLabToken("anything", null)).toBe(false);
    expect(verifyGitLabToken("anything", undefined)).toBe(false);
    expect(verifyGitLabToken("anything", "")).toBe(false);
  });
});
