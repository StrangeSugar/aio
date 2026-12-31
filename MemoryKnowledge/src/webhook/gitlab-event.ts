/**
 * GitLab Webhook 事件解析 —— 纯函数，无 IO，便于单测。
 *
 * 只关心"哪个分支有了新提交"这一件事：
 *   - Push Hook：`ref` 必须是 refs/heads/<branch>；`after` 全 0 表示删分支，忽略；
 *     commit 取 checkout_sha（GitLab 在对象存储/大于阈值时 after 可能被省略），回退 after。
 *   - Merge Request Hook：只在 `action === "merge"`（合并完成）时触发，分支取 target_branch；
 *     合并提交 SHA 不可靠（last_commit 是源分支的），仅在 payload 带 merge_commit_sha 时用于去重。
 *   - 其它事件（tag push / 评论 / pipeline …）一律 ignore。
 *
 * 注意：push 到未注册的分支也会走到这里，由调用方按仓库记录的 branch 判等后忽略。
 */

import { timingSafeEqual } from "node:crypto";

export type ParsedGitLabEvent =
  | { kind: "push"; branch: string; commit: string | null }
  | { kind: "merge_request"; branch: string; commit: string | null }
  | { kind: "ignore"; reason: string };

/** Git 的零 SHA（删分支 / 新建分支时 before 为全 0）。 */
const ZERO_SHA_RE = /^0+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** 取一个"看起来像 commit"的值：非空、非零 SHA。 */
function asCommit(value: unknown): string | null {
  const s = asNonEmptyString(value);
  if (!s || ZERO_SHA_RE.test(s)) return null;
  return s;
}

/**
 * 解析 GitLab webhook。
 * @param eventHeader `X-Gitlab-Event` 请求头（"Push Hook" / "Merge Request Hook" …）
 * @param payload 请求体 JSON
 */
export function parseGitLabEvent(eventHeader: string | undefined, payload: unknown): ParsedGitLabEvent {
  const body = asRecord(payload);
  if (!body) return { kind: "ignore", reason: "invalid payload" };

  const header = (eventHeader ?? "").trim().toLowerCase();
  // header 缺失时回退 object_kind（GitLab 各版本都有该字段）
  const objectKind = asNonEmptyString(body.object_kind)?.toLowerCase() ?? "";

  if (header === "push hook" || (!header && objectKind === "push")) {
    return parsePush(body);
  }
  if (header === "merge request hook" || (!header && objectKind === "merge_request")) {
    return parseMergeRequest(body);
  }
  if (header === "tag push hook" || objectKind === "tag_push") {
    return { kind: "ignore", reason: "tag push is not tracked" };
  }
  return { kind: "ignore", reason: `unsupported event: ${eventHeader || objectKind || "unknown"}` };
}

function parsePush(body: Record<string, unknown>): ParsedGitLabEvent {
  const ref = asNonEmptyString(body.ref);
  if (!ref) return { kind: "ignore", reason: "missing ref" };
  if (!ref.startsWith("refs/heads/")) {
    return { kind: "ignore", reason: `not a branch ref: ${ref}` };
  }
  const branch = ref.slice("refs/heads/".length);
  if (!branch) return { kind: "ignore", reason: "empty branch name" };

  const after = asNonEmptyString(body.after);
  if (after && ZERO_SHA_RE.test(after)) {
    return { kind: "ignore", reason: "branch deleted" };
  }

  return { kind: "push", branch, commit: asCommit(body.checkout_sha) ?? asCommit(after) };
}

function parseMergeRequest(body: Record<string, unknown>): ParsedGitLabEvent {
  const attrs = asRecord(body.object_attributes);
  if (!attrs) return { kind: "ignore", reason: "missing object_attributes" };

  const action = asNonEmptyString(attrs.action)?.toLowerCase() ?? "";
  const state = asNonEmptyString(attrs.state)?.toLowerCase() ?? "";
  if (action !== "merge" && state !== "merged") {
    return { kind: "ignore", reason: `merge request not merged (action=${action || "?"})` };
  }

  const branch = asNonEmptyString(attrs.target_branch);
  if (!branch) return { kind: "ignore", reason: "missing target_branch" };

  return {
    kind: "merge_request",
    branch,
    commit: asCommit(attrs.merge_commit_sha) ?? asCommit(attrs.squash_commit_sha),
  };
}

/**
 * 从 GitLab payload 提取仓库地址：优先 `project.git_http_url`，
 * 回退 `project.http_url` / `project.web_url`（web_url 不带 `.git`，由归一化处理）。
 */
export function extractGitLabRepoUrl(payload: unknown): string | null {
  const body = asRecord(payload);
  if (!body) return null;
  const project = asRecord(body.project);
  if (!project) return null;
  for (const key of ["git_http_url", "http_url", "web_url"]) {
    const value = asNonEmptyString(project[key]);
    if (value) return value;
  }
  return null;
}

/**
 * 仓库地址比较口径：协议/主机小写、去默认端口、去末尾 `/`、去末尾 `.git`。
 * 解析失败时退化为字符串归一并尽量去 `.git`。
 */
export function normalizeRepoUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    const path = u.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
    return `${u.protocol.toLowerCase()}//${u.host}${path}`;
  } catch {
    return trimmed.replace(/\.git$/i, "").toLowerCase();
  }
}

/**
 * 生成用于 SQL 预筛的 repo_url 候选（原串 / 去尾斜杠 / 带或去 `.git`），
 * 查出后再用 normalizeRepoUrl 复核。
 */
export function repoUrlCandidates(raw: string): string[] {
  const set = new Set<string>();
  const add = (value: string) => {
    const base = value.trim().replace(/\/+$/, "");
    if (!base) return;
    set.add(base);
    set.add(base.endsWith(".git") ? base.slice(0, -4) : `${base}.git`);
  };
  add(raw);
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    u.search = "";
    u.hostname = u.hostname.toLowerCase();
    add(u.href.replace(/\/+$/, ""));
  } catch {
    // not a URL — raw variant only
  }
  return [...set];
}

/**
 * 校验 `X-Gitlab-Token`：恒定时间比较，避免按字节比较泄露 token 前缀。
 * expected 为空（未配置 token）时一律 false —— webhook 默认关闭。
 */
export function verifyGitLabToken(provided: string | undefined, expected: string | null | undefined): boolean {
  if (!expected) return false;
  if (typeof provided !== "string" || provided.length === 0) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
