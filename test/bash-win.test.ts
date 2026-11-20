/**
 * ADR 0028 — Windows command execution.
 *
 * Two traps, both of which fail SILENTLY (exit 0, empty output):
 *
 *  1. `spawn("cmd.exe", ["/d","/s","/c", cmd])` makes Node apply its own argv
 *     quoting, mangling any command that itself contains quotes. Proven with
 *     `node -e "console.log(1+1)"`: empty output, status 0.
 *  2. A zh-CN Windows emits GBK (CP936) bytes on a pipe, and `CHCP=65001` as an
 *     environment variable is inert — chcp is a command, not a setting.
 *
 * The decode half is tested as a PURE FUNCTION. Measuring it end-to-end is
 * unreliable: the console code page is process-global mutable state, so the
 * same `echo 中文` spawn returns GBK from a plain `node` process but UTF-8 from
 * inside a vitest worker. Asserting on live bytes would produce a test that
 * passes for the wrong reason.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildBashTool, decodeWindowsOutput } from "../src/tools/bash.js";
import { loadConfig } from "../src/core/config.js";
import type { Config, ToolContext } from "../src/core/types.js";

const isWin = process.platform === "win32";

async function run(command: string) {
  const dir = mkdtempSync(join(tmpdir(), "lh-bash-"));
  const cfg = loadConfig({
    cwd: dir,
    workspaceRoot: dir,
    apiKey: "sk-test",
    permissionMode: "danger-full-access",
  } as unknown as Partial<Config>);
  const tool = buildBashTool(cfg);
  const c: ToolContext = {
    cwd: dir,
    workspaceRoot: dir,
    signal: new AbortController().signal,
    permissionMode: "danger-full-access",
    askApproval: async () => ({ decision: "accept" as const }),
    resolvePath: (p: string) => resolve(dir, p),
  };
  try {
    const r = await tool.execute({ command }, c);
    return { content: r.content ?? "", isError: r.isError === true };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* lock */
    }
  }
}

describe("decodeWindowsOutput (ADR 0028)", () => {
  it("REGRESSION: GBK bytes decode to Chinese instead of U+FFFD", () => {
    // "中文测试" in CP936. Decoding these as UTF-8 yields replacement chars.
    const gbk = Buffer.from("d6d0cec4b2e2cad40d0a", "hex");
    expect(gbk.toString("utf8")).toContain("\uFFFD"); // the old behaviour
    const out = decodeWindowsOutput(gbk);
    expect(out).toContain("中文测试");
    expect(out).not.toContain("\uFFFD");
  });

  it("leaves valid UTF-8 alone (many tools emit UTF-8 regardless of code page)", () => {
    const utf8 = Buffer.from("中文测试\n", "utf8");
    expect(decodeWindowsOutput(utf8)).toBe("中文测试\n");
  });

  it("keeps pure ASCII untouched", () => {
    expect(decodeWindowsOutput(Buffer.from("hello\n", "ascii"))).toBe(
      "hello\n",
    );
  });

  it("does not corrupt mixed ASCII + GBK output", () => {
    const buf = Buffer.concat([
      Buffer.from("stdout: ", "ascii"),
      Buffer.from("d6d0cec4", "hex"),
    ]);
    const out = decodeWindowsOutput(buf);
    expect(out).toBe("stdout: 中文");
  });

  it("falls back to the raw string when GBK decoding is unavailable", () => {
    // Must not throw even for bytes that are invalid in both encodings.
    const junk = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
    expect(() => decodeWindowsOutput(junk)).not.toThrow();
  });
});

describe.skipIf(!isWin)("bash on Windows (ADR 0028)", () => {
  it("REGRESSION: a quoted inline script actually runs (was silent empty output)", async () => {
    // Through `spawn(cmd.exe, [...])` this printed NOTHING and exited 0.
    const r = await run('node -e "console.log(1+1)"');
    expect(r.isError, r.content).toBe(false);
    expect(r.content).toContain("2");
  });

  it("keeps quotes intact across a && chain", async () => {
    const r = await run('echo "hello" && echo "world"');
    expect(r.isError, r.content).toBe(false);
    expect(r.content).toContain("hello");
    expect(r.content).toContain("world");
  });

  it("still runs a plain command", async () => {
    const r = await run("echo plain-ok");
    expect(r.isError).toBe(false);
    expect(r.content).toContain("plain-ok");
  });
});
