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
    // Unscoped bash calls get a unique non-family key and are refused by
    // remember/allows, so a caller that forgets the scope can never fall back
    // to a family-wide auto-allow.
    const unscoped = approvalKey("bash", "git status --short");
    expect(unscoped.family).toBe("*");
    expect(unscoped.key).toBe(`bash:unscoped:${unscoped.key.split(":")[2]}`);
    expect(approvalKey("write_file", "src/x.ts")).toEqual({
      key: "write_file:*",
      family: "*",
    });
  });

  it("unscoped bash can never be remembered or auto-allowed", () => {
    const policy = new ApprovalPolicy(file);
    policy.remember("bash", "执行命令：git status");
    expect(policy.allows("bash", "执行命令：git status")).toBe(false);
    expect(policy.list()).toEqual([]);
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
    expect(policy.allows("bash", "执行命令：git status", "git status")).toBe(false);
    policy.remember("bash", "执行命令：git status", "git status");
    expect(policy.allows("bash", "执行命令：git status", "git status")).toBe(true);
    expect(policy.allows("bash", "执行命令：git diff", "git diff")).toBe(false);
    expect(policy.allows("bash", "执行命令：git push", "git push")).toBe(false);

    const reloaded = new ApprovalPolicy(file);
    expect(reloaded.list().map((r) => r.key)).toEqual(["bash:git status"]);
    expect(reloaded.list()[0]!.reason).toContain("git status");
    expect(reloaded.revoke("bash:git status")).toBe(true);
    expect(reloaded.allows("bash", "执行命令：git status", "git status")).toBe(false);
    expect(new ApprovalPolicy(file).list()).toEqual([]);
  });
});
