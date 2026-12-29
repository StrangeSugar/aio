import { describe, expect, it } from "vitest";

import { resolveGitAuth } from "./config.js";

describe("resolveGitAuth", () => {
  it("环境变量配置了用户名时优先使用环境变量", () => {
    expect(
      resolveGitAuth(
        { username: "old-user", password: "old-pw" },
        { username: "env-user", password: "env-token" },
      ),
    ).toEqual({ username: "env-user", password: "env-token" });
  });

  it("环境变量未配置用户名时回退旧凭据", () => {
    expect(
      resolveGitAuth(
        { username: "old-user", password: "old-pw" },
        { username: "", password: "env-token" },
      ),
    ).toEqual({ username: "old-user", password: "old-pw" });
  });

  it("均未配置时返回空凭据", () => {
    expect(resolveGitAuth(undefined, { username: "", password: "" })).toEqual({
      username: undefined,
      password: undefined,
    });
  });
});
