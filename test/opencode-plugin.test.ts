/**
 * OpenCode MCP plugin: JSON-RPC handshake, tool listing, status probe
 * and an async run→poll job cycle against a fake opencode binary
 * (OPENCODE_BIN), so no real OpenCode account/session is touched.
 */
import { spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";

const PLUGIN = join(process.cwd(), "plugins", "opencode", "opencode-mcp.mjs");

let child: ChildProcess | null = null;
let tmp = "";

afterEach(() => {
  try {
    child?.kill();
  } catch {
    /* already gone */
  }
  child = null;
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = "";
});

function fakeOpenCode(): string {
  tmp = mkdtempSync(join(tmpdir(), "fake-opencode-"));
  if (process.platform === "win32") {
    const p = join(tmp, "fake-opencode.cmd");
    writeFileSync(
      p,
      "@echo off\r\necho FAKE-ARGS:%*\r\nif \"%1\"==\"--version\" echo fake-1.0\r\n",
      "utf8",
    );
    return p;
  }
  const p = join(tmp, "fake-opencode");
  writeFileSync(p, "#!/bin/sh\necho \"FAKE-ARGS:$@\"\nif [ \"$1\" = \"--version\" ]; then echo fake-1.0; fi\n");
  chmodSync(p, 0o755);
  return p;
}

interface RpcClient {
  call: (id: number, method: string, params?: unknown) => Promise<any>;
  notify: (method: string, params?: unknown) => void;
}

function startPlugin(env: Record<string, string>): RpcClient {
  child = spawn(process.execPath, [PLUGIN], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const rl = createInterface({ input: child.stdout! });
  rl.on("line", (line) => {
    try {
      const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    } catch {
      /* ignore non-JSON stdout */
    }
  });
  return {
    call: (id, method, params) =>
      new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }) + "\n");
      }),
    notify: (method, params) => {
      child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, params: params ?? {} }) + "\n");
    },
  };
}

describe("opencode MCP plugin", () => {
  it("handshakes, lists tools, probes status and runs a job end-to-end (fake binary)", async () => {
    const fake = fakeOpenCode();
    const rpc = startPlugin({ OPENCODE_BIN: fake });

    const init = await rpc.call(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      clientInfo: { name: "test", version: "0" },
    });
    expect(init.serverInfo.name).toBe("witness-opencode");

    rpc.notify("notifications/initialized", {});

    const listed = await rpc.call(2, "tools/list", {});
    const names = (listed.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toEqual(["opencode_status", "opencode_run", "opencode_job"]);

    const status = await rpc.call(3, "tools/call", {
      name: "opencode_status",
      arguments: {},
    });
    expect(status.content[0].text).toContain("fake-1.0");

    const run = await rpc.call(4, "tools/call", {
      name: "opencode_run",
      arguments: { prompt: "hello task", title: "测试任务" },
    });
    const started = run.content[0].text as string;
    expect(started).toContain("已在后台启动");
    const jobId = /oc-\d+-\d+/.exec(started)?.[0];
    expect(jobId).toBeTruthy();

    let finalText = "";
    const deadline = Date.now() + 20_000;
    let id = 10;
    while (Date.now() < deadline) {
      const poll = await rpc.call(id++, "tools/call", {
        name: "opencode_job",
        arguments: { jobId },
      });
      finalText = poll.content[0].text as string;
      if (finalText.includes("done")) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(finalText).toContain("done");
    expect(finalText).toContain("FAKE-ARGS");
    expect(finalText).toContain("hello task");
  }, 30_000);
});
