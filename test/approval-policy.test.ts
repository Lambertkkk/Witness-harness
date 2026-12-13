import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalKey, ApprovalPolicy } from "../src/server/approval-policy.js";

let dir = "";
let file = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "witness-approval-"));
  file = join(dir, "approval-rules.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ApprovalPolicy", () => {
  it("keys scoped rules by the tool-declared scope", () => {
    // bash scope = program+subcommand (approvalScope), run_script =
    // content hash. The reason's first word must NOT collapse them:
    // the old key for "执行命令：git status" was `bash:执行命令：git`,
    // which also matched `git push` and `git reset --hard`.
    expect(approvalKey("bash", "执行命令：git status --short", "git status")).toEqual({
      key: "bash:git status",
      family: "git status",
    });
    expect(approvalKey("run_script", "运行脚本", "script:node:abc123")).toEqual({
      key: "run_script:script:node:abc123",
      family: "script:node:abc123",
    });
    // Unscoped fallback keeps the legacy shapes for tools that pass none.
    expect(approvalKey("bash", "git status --short")).toEqual({
      key: "bash:git",
      family: "git",
    });
    expect(approvalKey("write_file", "src/x.ts")).toEqual({
      key: "write_file:*",
      family: "*",
    });
  });

  it("scoped remember does not authorize other scopes", () => {
    const policy = new ApprovalPolicy(file);
    policy.remember("bash", "执行命令：git status", "git status");
    expect(policy.allows("bash", "执行命令：git status", "git status")).toBe(true);
    expect(policy.allows("bash", "执行命令：git push origin main", "git push")).toBe(false);
    expect(policy.allows("bash", "执行命令：git reset --hard HEAD", "git reset")).toBe(false);
    // A scoped call must not match a legacy wildcard rule either.
    policy.remember("run_script", "运行脚本");
    expect(policy.allows("run_script", "运行脚本", "script:node:other")).toBe(false);
    expect(policy.allows("run_script", "运行脚本")).toBe(true);
  });

  it("remembers, persists across instances, and revokes", () => {
    const policy = new ApprovalPolicy(file);
    expect(policy.allows("bash", "git diff")).toBe(false);
    policy.remember("bash", "git status");
    expect(policy.allows("bash", "git diff HEAD")).toBe(true);
    expect(policy.allows("bash", "npm test")).toBe(false);

    const reloaded = new ApprovalPolicy(file);
    expect(reloaded.list().map((r) => r.key)).toEqual(["bash:git"]);
    expect(reloaded.revoke("bash:git")).toBe(true);
    expect(reloaded.allows("bash", "git status")).toBe(false);
    expect(new ApprovalPolicy(file).list()).toEqual([]);
  });
});
