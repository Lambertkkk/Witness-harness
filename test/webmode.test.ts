import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.js";
import { buildTools } from "../src/tools/index.js";
import { buildSystemPrompt } from "../src/core/prompt.js";
import type { Config } from "../src/core/types.js";

function cfg(dir: string, extra: Partial<Config> = {}): Config {
  return loadConfig({
    provider: "deepseek",
    apiKey: "sk-test",
    cwd: dir,
    workspaceRoot: dir,
    sessionsDir: join(dir, ".harness", "sessions"),
    instructionFiles: [],
    ...extra,
  });
}

describe("Web mode: builtin vs tools vs off (ADR 0016)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-web-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("defaults: DeepSeek -> builtin, LongCat -> off", () => {
    expect(cfg(dir, { provider: "deepseek" }).webMode).toBe("builtin");
    expect(cfg(dir, { provider: "longcat" }).webMode).toBe("off");
  });

  it("HARNESS_WEB_MODE env wins over the provider default", () => {
    const prev = process.env.HARNESS_WEB_MODE;
    try {
      process.env.HARNESS_WEB_MODE = "tools";
      expect(cfg(dir, { provider: "deepseek" }).webMode).toBe("tools");
      process.env.HARNESS_WEB_MODE = "off";
      expect(cfg(dir, { provider: "deepseek" }).webMode).toBe("off");
    } finally {
      if (prev === undefined) delete process.env.HARNESS_WEB_MODE;
      else process.env.HARNESS_WEB_MODE = prev;
    }
  });

  it("builtin + thinking: NO client web tools (server handles search)", () => {
    const c = cfg(dir, { thinking: true, webMode: "builtin" });
    const names = buildTools(c).map((t) => t.name);
    expect(names).not.toContain("web_search");
    expect(names).not.toContain("web_fetch");
  });

  it("REGRESSION: builtin + NO thinking falls back to client web tools", () => {
    // Server web tools require thinking mode (live-verified 400), so the client
    // tools must come back — otherwise the model has NO web access at all.
    const c = cfg(dir, { thinking: false, webMode: "builtin" });
    const names = buildTools(c).map((t) => t.name);
    expect(names).toContain("web_search");
    expect(names).toContain("web_fetch");
  });

  it("tools mode always exposes the client tools", () => {
    for (const thinking of [true, false]) {
      const names = buildTools(cfg(dir, { thinking, webMode: "tools" })).map(
        (t) => t.name,
      );
      expect(names).toContain("web_search");
    }
  });

  it("off mode exposes no web tools at all", () => {
    const names = buildTools(cfg(dir, { thinking: true, webMode: "off" })).map(
      (t) => t.name,
    );
    expect(names).not.toContain("web_search");
  });
});

describe("User meta in the system prompt (ADR 0016)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-meta-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("injects the current date when userMeta is on", () => {
    const p = buildSystemPrompt(cfg(dir, { userMeta: true }), []);
    expect(p).toContain("当前日期：");
    expect(p).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("omits it when userMeta is off", () => {
    const p = buildSystemPrompt(cfg(dir, { userMeta: false }), []);
    expect(p).not.toContain("当前日期：");
  });
});
