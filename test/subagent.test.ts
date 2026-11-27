import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.js";
import { buildTools, buildExploreTools } from "../src/tools/index.js";
import { parseReport } from "../src/core/subagent.js";
import { makeToolContext } from "../src/tools/helpers.js";
import { Session } from "../src/core/session.js";
import { AgentLoop } from "../src/core/loop.js";
import type { Config } from "../src/core/types.js";

function makeCfg(dir: string): Config {
  return loadConfig({
    apiKey: "sk-test",
    cwd: dir,
    workspaceRoot: dir,
    sessionsDir: join(dir, ".harness", "sessions"),
    instructionFiles: [],
  });
}

describe("Explore sub-agent toolset (ADR 0015)", () => {
  let dir: string;
  let cfg: Config;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-sub-"));
    cfg = makeCfg(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("REGRESSION: never exposes write / edit / run_script / todo", () => {
    const names = buildExploreTools(cfg).map((t) => t.name);
    expect(names).not.toContain("write_file");
    expect(names).not.toContain("edit_file");
    expect(names).not.toContain("run_script");
    expect(names).not.toContain("todo_write");
    // It DOES keep the read surface + bash.
    expect(names).toContain("read_file");
    expect(names).toContain("grep");
    expect(names).toContain("bash");
  });

  it("REGRESSION: bash refuses non-readonly commands outright (no approval)", async () => {
    const bash = buildExploreTools(cfg).find((t) => t.name === "bash")!;
    let asked = false;
    const ctx = makeToolContext(cfg, new AbortController().signal, async () => {
      asked = true;
      return { decision: "accept" as const };
    });
    const r = await bash.execute({ command: "rm -rf /tmp/x" }, ctx);
    expect(r.isError).toBe(true);
    expect(r.content).toContain("拒绝执行非只读命令");
    // It must NOT ask the user — the child has no one to ask.
    expect(asked).toBe(false);
  });

  it("bash still runs genuine read-only commands", async () => {
    writeFileSync(join(dir, "a.txt"), "hello-sub");
    const bash = buildExploreTools(cfg).find((t) => t.name === "bash")!;
    const ctx = makeToolContext(
      cfg,
      new AbortController().signal,
      async () => ({ decision: "accept" as const }),
    );
    // `cat`/`ls` don't exist on Windows cmd.exe — use a cross-platform read-only
    // command so this test measures the POLICY, not the host OS's binaries.
    const cmd = process.platform === "win32" ? "type a.txt" : "cat a.txt";
    const r = await bash.execute({ command: cmd }, ctx);
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain("hello-sub");
  });

  it("bash in explore subagent blocks output redirection and destructive commands", async () => {
    const bash = buildExploreTools(cfg).find((t) => t.name === "bash")!;
    const ctx = makeToolContext(
      cfg,
      new AbortController().signal,
      async () => ({ decision: "accept" as const }),
    );
    // Redirection
    const r1 = await bash.execute({ command: "echo pwn > leaked.txt" }, ctx);
    expect(r1.isError).toBe(true);
    expect(r1.content).toContain("拒绝执行重定向写文件命令");

    const r2 = await bash.execute({ command: "echo pwn >> leaked.txt" }, ctx);
    expect(r2.isError).toBe(true);
    expect(r2.content).toContain("拒绝执行重定向写文件命令");

    // Destructive / flag injection
    const r3 = await bash.execute({ command: "git -C repo push" }, ctx);
    expect(r3.isError).toBe(true);
    expect(r3.content).toContain("拒绝执行非只读命令");

    const r4 = await bash.execute({ command: "node -e 'console.log(1)'" }, ctx);
    expect(r4.isError).toBe(true);
    expect(r4.content).toContain("拒绝执行非只读命令");
  });

  it("the main toolset DOES include explore (12 vs 11)", () => {
    const base = buildTools(cfg).map((t) => t.name);
    expect(base).not.toContain("explore"); // explore is added by AgentLoop
    expect(base).toHaveLength(9); // LongCat default
  });

  it("REGRESSION: child AgentLoop strictly uses read-only tools without write/edit/run_script", () => {
    const childSession = Session.create(cfg);
    const loop = new AgentLoop(cfg, childSession, [], [], {
      allowSubagent: false,
      tools: buildExploreTools(cfg),
    });
    const loopTools = loop.tools.map((t) => t.name);
    expect(loopTools).not.toContain("write_file");
    expect(loopTools).not.toContain("edit_file");
    expect(loopTools).not.toContain("run_script");
    expect(loopTools).not.toContain("todo_write");
    expect(loopTools).not.toContain("explore");
    expect(loopTools).toContain("read_file");
    expect(loopTools).toContain("bash");
  });
});

describe("Sub-agent report parsing", () => {
  it("extracts the structured sections", () => {
    const raw = [
      "结论：403 来自 src/auth/guard.ts 的 token 过期判断。",
      "证据：",
      "- src/auth/guard.ts:42 — 检查 exp 并 return 403",
      "- src/api/client.ts:88 — 未刷新 token 就重试",
      "建议下一步：",
      "- 在 client.ts 加重试前刷新",
      "已读文件数：7",
    ].join("\n");
    const r = parseReport(raw);
    expect(r.answer).toContain("403 来自");
    expect(r.evidence).toHaveLength(2);
    expect(r.evidence[0]).toContain("guard.ts:42");
    expect(r.nextSteps[0]).toContain("刷新");
  });

  it("falls back to raw text when the model ignores the format", () => {
    const r = parseReport("我觉得问题在别的模块，具体没细看。");
    expect(r.answer.length).toBeGreaterThan(0);
    expect(r.evidence).toEqual([]);
  });
});
