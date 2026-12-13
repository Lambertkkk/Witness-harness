/**
 * ADR 0048 — retention for harness-owned temp dirs, and MCP request
 * cancellation.
 *
 * The pre-fix behaviour had two leaks:
 *  - `.harness/spill` grew without bound (one file per oversized tool result);
 *  - a cancelled `tools/call` stayed pending for the full 60s timeout while
 *    the server kept working, because the client never withdrew it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  sweepDirectory,
  sweepSpillDir,
  SPILL_MAX_FILES,
  resetSpillSweepThrottle,
} from "../src/tools/helpers.js";
import { McpClient } from "../src/core/mcp.js";
import { loadConfig } from "../src/core/config.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lh-retention-"));
  resetSpillSweepThrottle();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Create `n` files in `target` with strictly increasing mtimes (index 0 = oldest). */
function seed(
  target: string,
  n: number,
  size = 16,
  now = Date.now(),
): string[] {
  mkdirSync(target, { recursive: true });
  const paths: string[] = [];
  for (let i = 0; i < n; i++) {
    const p = join(target, `spill-${String(i).padStart(4, "0")}.txt`);
    writeFileSync(p, "x".repeat(size), "utf8");
    // Distinct mtimes: same-millisecond writes would make "keep the newest"
    // ambiguous and turn this into a flaky test.
    const t = (now + i * 1000) / 1000;
    utimesSync(p, t, t);
    paths.push(p);
  }
  return paths;
}

describe("ADR 0048: spill retention", () => {
  it("keeps only the newest N files", () => {
    const spill = join(dir, ".harness", "spill");
    seed(spill, 12);
    const r = sweepSpillDir(dir, { maxFiles: 5, maxTotalBytes: 1e9, maxAgeMs: 1e12 });
    expect(r.deleted).toBe(7);
    expect(readdirSync(spill)).toHaveLength(5);
    // The surviving files are the most recently written ones.
    expect(readdirSync(spill).sort()).toEqual(
      ["spill-0007.txt", "spill-0008.txt", "spill-0009.txt", "spill-0010.txt", "spill-0011.txt"],
    );
  });

  it("honours the total-byte budget", () => {
    const spill = join(dir, ".harness", "spill");
    seed(spill, 10, 100);
    const r = sweepSpillDir(dir, {
      maxFiles: 1e6,
      maxTotalBytes: 250,
      maxAgeMs: 1e12,
    });
    expect(r.deleted).toBeGreaterThan(0);
    expect(r.freedBytes).toBeGreaterThan(0);
    expect(readdirSync(spill).length).toBeLessThanOrEqual(3);
  });

  it("drops files older than the age limit", () => {
    const spill = join(dir, ".harness", "spill");
    seed(spill, 4);
    const r = sweepSpillDir(dir, {
      maxFiles: 1e6,
      maxTotalBytes: 1e12,
      maxAgeMs: 1,
      now: Date.now() + 10_000,
    });
    expect(r.deleted).toBe(4);
    expect(readdirSync(spill)).toHaveLength(0);
  });

  it("is a no-op on a missing directory and never throws", () => {
    expect(() => sweepSpillDir(join(dir, "nope"))).not.toThrow();
    expect(sweepSpillDir(join(dir, "nope")).deleted).toBe(0);
  });

  it("default policy keeps the window bounded", () => {
    const spill = join(dir, ".harness", "spill");
    seed(spill, SPILL_MAX_FILES + 25, 32);
    sweepSpillDir(dir, { maxAgeMs: 1e12 });
    expect(readdirSync(spill).length).toBeLessThanOrEqual(SPILL_MAX_FILES);
  });

  it("sweeps a generic harness directory with the same oldest-first order", () => {
    const scripts = join(dir, ".harness", "scripts");
    seed(scripts, 8);
    const r = sweepDirectory(scripts, {
      maxFiles: 3,
      maxTotalBytes: 1e9,
      maxAgeMs: 1e12,
    });
    expect(r.deleted).toBe(5);
    expect(readdirSync(scripts).sort()).toEqual([
      "spill-0005.txt",
      "spill-0006.txt",
      "spill-0007.txt",
    ]);
  });
});

describe("ADR 0048: MCP request cancellation", () => {
  /** A minimal MCP server that never answers `tools/call`, and logs cancels. */
  function writeServer(hdir: string): { script: string; log: string } {
    const log = join(hdir, "cancel.log");
    const script = join(hdir, "server.cjs");
    writeFileSync(
      script,
      `
const fs = require("fs");
const log = ${JSON.stringify(log)};
let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } }) + "\\n");
    } else if (msg.method === "tools/list") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [
        { name: "slow", description: "never returns", inputSchema: { type: "object" } }
      ] } }) + "\\n");
    } else if (msg.method === "notifications/cancelled") {
      fs.appendFileSync(log, "cancelled:" + msg.params.requestId + "\\n");
    }
    // tools/call is deliberately never answered.
  }
});
`,
      "utf8",
    );
    return { script, log };
  }

  it("withdraws an in-flight tools/call when the signal aborts", async () => {
    const hdir = join(dir, ".harness");
    mkdirSync(hdir, { recursive: true });
    const { script, log } = writeServer(hdir);
    writeFileSync(
      join(hdir, "mcp.json"),
      JSON.stringify({
        servers: [
          { name: "slow-server", command: process.execPath, args: [script] },
        ],
      }),
    );

    const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-test", trustWorkspaceMcp: true });
    const client = new McpClient(cfg);
    const statuses = await client.connectAll();
    expect(statuses[0]?.connected).toBe(true);

    const tool = client
      .getTools()
      .find((t) => t.name.endsWith("__slow"))!;
    expect(tool).toBeDefined();

    const ac = new AbortController();
    const ctx = {
      cwd: dir,
      workspaceRoot: dir,
      signal: ac.signal,
      permissionMode: "workspace-write" as const,
      askApproval: async () => ({ decision: "accept" as const }),
      resolvePath: (p: string) => p,
    };

    const pending = tool.execute({}, ctx as never);
    // Let the request reach the server, then cancel it.
    await new Promise((r) => setTimeout(r, 150));
    ac.abort();

    const res = await pending;
    expect(res.isError).toBe(true);
    expect(res.content).toContain("已取消");

    // The server must have been told to abandon the work.
    await new Promise((r) => setTimeout(r, 150));
    const logText = readFileSync(log, "utf8");
    expect(logText).toMatch(/cancelled:\d+/);

    client.disconnect();
  }, 20_000);

  it("fails every pending request on disconnect instead of waiting out the timeout", async () => {
    const hdir = join(dir, ".harness");
    mkdirSync(hdir, { recursive: true });
    const { script } = writeServer(hdir);
    writeFileSync(
      join(hdir, "mcp.json"),
      JSON.stringify({
        servers: [{ name: "hang-server", command: process.execPath, args: [script] }],
      }),
    );
    const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-test", trustWorkspaceMcp: true });
    const client = new McpClient(cfg);
    await client.connectAll();
    const tool = client.getTools().find((t) => t.name.endsWith("__slow"))!;

    const ac = new AbortController();
    const started = Date.now();
    const pending = tool.execute(
      {},
      {
        cwd: dir,
        workspaceRoot: dir,
        signal: ac.signal,
        permissionMode: "workspace-write" as const,
        askApproval: async () => ({ decision: "accept" as const }),
        resolvePath: (p: string) => p,
      } as never,
    );
    await new Promise((r) => setTimeout(r, 100));
    client.disconnect();
    const res = await pending; // resolves because disconnect rejects pending
    expect(res.isError).toBe(true);
    // Far below the 60s default timeout.
    expect(Date.now() - started).toBeLessThan(5000);
  }, 20_000);

  it("refuses to even send a request once the signal is already aborted", async () => {
    const hdir = join(dir, ".harness");
    mkdirSync(hdir, { recursive: true });
    const { script } = writeServer(hdir);
    writeFileSync(
      join(hdir, "mcp.json"),
      JSON.stringify({
        servers: [{ name: "pre-aborted", command: process.execPath, args: [script] }],
      }),
    );
    const cfg = loadConfig({ cwd: dir, workspaceRoot: dir, apiKey: "sk-test", trustWorkspaceMcp: true });
    const client = new McpClient(cfg);
    await client.connectAll();
    const tool = client.getTools().find((t) => t.name.endsWith("__slow"))!;

    const ac = new AbortController();
    ac.abort();
    const res = await tool.execute(
      {},
      {
        cwd: dir,
        workspaceRoot: dir,
        signal: ac.signal,
        permissionMode: "workspace-write" as const,
        askApproval: async () => ({ decision: "accept" as const }),
        resolvePath: (p: string) => p,
      } as never,
    );
    expect(res.isError).toBe(true);
    expect(res.content).toContain("已取消");
    client.disconnect();
  }, 20_000);
});
