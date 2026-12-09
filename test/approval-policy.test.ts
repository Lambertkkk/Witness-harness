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
  it("keys bash rules by first command token", () => {
    expect(approvalKey("bash", "git status --short")).toEqual({
      key: "bash:git",
      family: "git",
    });
    expect(approvalKey("write_file", "src/x.ts")).toEqual({
      key: "write_file:*",
      family: "*",
    });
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
