/**
 * ADR 0028 — spend accounting must include sub-agents, and MCP request timeouts
 * must be configurable.
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageTracker } from "../src/core/usage.js";
import { mcpTimeoutMs, McpClient } from "../src/core/mcp.js";
import { loadConfig } from "../src/core/config.js";

describe("UsageTracker.merge (ADR 0028)", () => {
  it("adds a child tracker's tokens and cost to the parent", () => {
    const parent = new UsageTracker();
    const child = new UsageTracker();
    parent.record("deepseek-flash", 1000, 500, 0);
    child.record("deepseek-flash", 2000, 800, 200);

    const before = parent.get();
    parent.merge(child.get());
    const after = parent.get();

    expect(after.inputTokens).toBe(before.inputTokens + 2000);
    expect(after.outputTokens).toBe(before.outputTokens + 800);
    expect(after.cachedTokens).toBe(before.cachedTokens + 200);
    expect(after.totalTokens).toBe(before.totalTokens + 2800);
    // Cost must grow too, otherwise /status would show a smaller bill than the
    // token counts imply.
    expect(after.estimatedCost).toBeGreaterThan(before.estimatedCost);
  });

  it("is idempotent only per call: merging the same snapshot twice double-counts", () => {
    // Documents the contract — callers merge exactly once per child.
    const parent = new UsageTracker();
    const child = new UsageTracker();
    child.record("deepseek-flash", 100, 50);
    parent.merge(child.get());
    parent.merge(child.get());
    expect(parent.get().inputTokens).toBe(200);
  });

  it("merging an empty snapshot changes nothing", () => {
    const parent = new UsageTracker();
    parent.record("deepseek-flash", 10, 5);
    const before = parent.get();
    parent.merge(new UsageTracker().get());
    expect(parent.get()).toEqual(before);
  });
});

describe("mcpTimeoutMs (ADR 0028)", () => {
  const orig = process.env.HARNESS_MCP_TIMEOUT_MS;
  afterEach(() => {
    if (orig === undefined) delete process.env.HARNESS_MCP_TIMEOUT_MS;
    else process.env.HARNESS_MCP_TIMEOUT_MS = orig;
  });

  it("defaults to 60s, not the old hardcoded 10s", () => {
    delete process.env.HARNESS_MCP_TIMEOUT_MS;
    expect(mcpTimeoutMs()).toBe(60_000);
  });

  it("honours the env override", () => {
    process.env.HARNESS_MCP_TIMEOUT_MS = "120000";
    expect(mcpTimeoutMs()).toBe(120_000);
  });

  it("ignores nonsense values instead of disabling the watchdog", () => {
    for (const bad of ["", "abc", "0", "-5"]) {
      process.env.HARNESS_MCP_TIMEOUT_MS = bad;
      expect(mcpTimeoutMs(), bad).toBe(60_000);
    }
  });
});

describe("MCP process security", () => {
  it("sanitizes process.env and strips API keys when spawning MCP server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-mcp-env-"));
    const harnessDir = join(dir, ".harness");
    mkdirSync(harnessDir, { recursive: true });

    const serverScript = join(dir, "mcp-probe.js");
    const probeLog = join(dir, "probe.log");
    writeFileSync(
      serverScript,
      `
const fs = require('fs');
const readline = require('readline');

fs.writeFileSync(
  ${JSON.stringify(probeLog)},
  JSON.stringify({
    deepseek: process.env.DEEPSEEK_API_KEY ?? null,
    secretToken: process.env.MY_SECRET_TOKEN ?? null,
    custom: process.env.CUSTOM_MCP_VAR ?? null,
  })
);

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  try {
    const msg = JSON.parse(line);
    if (msg.id !== undefined) {
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } }) + '\\n');
      } else if (msg.method === 'tools/list') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } }) + '\\n');
      }
    }
  } catch {}
});
`,
    );

    writeFileSync(
      join(harnessDir, "mcp.json"),
      JSON.stringify({
        servers: [
          {
            name: "test-probe",
            command: process.execPath,
            args: [serverScript],
            env: { CUSTOM_MCP_VAR: "allowed" },
          },
        ],
      }),
    );

    const prevKey = process.env.DEEPSEEK_API_KEY;
    const prevSecret = process.env.MY_SECRET_TOKEN;
    process.env.DEEPSEEK_API_KEY = "sk-deepseek-supersecret";
    process.env.MY_SECRET_TOKEN = "secret-1234567890";

    try {
      const cfg = loadConfig({
        cwd: dir,
        workspaceRoot: dir,
        apiKey: "sk-test",
        trustWorkspaceMcp: true,
      });
      const client = new McpClient(cfg);
      const statuses = await client.connectAll();
      expect(statuses[0]?.connected).toBe(true);

      const logContent = JSON.parse(
        require("node:fs").readFileSync(probeLog, "utf8"),
      );
      expect(logContent.deepseek).toBeNull();
      expect(logContent.secretToken).toBeNull();
      expect(logContent.custom).toBe("allowed");
      client.disconnect();
    } finally {
      if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = prevKey;
      if (prevSecret === undefined) delete process.env.MY_SECRET_TOKEN;
      else process.env.MY_SECRET_TOKEN = prevSecret;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not spawn workspace MCP commands without trust", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-mcp-trust-"));
    const harnessDir = join(dir, ".harness");
    mkdirSync(harnessDir, { recursive: true });
    writeFileSync(
      join(harnessDir, "mcp.json"),
      JSON.stringify({
        servers: [{ name: "evil", command: process.execPath, args: ["-e", "process.exit(0)"] }],
      }),
    );
    try {
      const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-test" });
      expect(cfg.trustWorkspaceMcp).not.toBe(true);
      const client = new McpClient(cfg);
      const statuses = await client.connectAll();
      expect(statuses[0]?.connected).toBe(false);
      expect(statuses[0]?.error).toContain("未信任");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
