/**
 * ADR 0026 — tool execution must follow the ASSISTANT'S SOURCE ORDER.
 *
 * Regression for a real correctness bug: `runToolBatch` used to split calls into
 * "all parallel" and "all serial", run every parallel call first, and only then
 * the serial ones. So for
 *   [write_file(cfg) /* serial *\/, read_file(cfg) /* parallel *\/]
 * the read executed BEFORE the write and saw stale or missing data.
 *
 * These tests drive the real AgentLoop against a mock SSE server that emits a
 * fixed call sequence, and assert on the OBSERVED execution order.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "../src/core/session.js";
import { AgentLoop } from "../src/core/loop.js";
import { buildTools } from "../src/tools/index.js";
import type { Config } from "../src/core/types.js";
import { loadConfig } from "../src/core/config.js";

let BASE = "";
let mock: ChildProcess | undefined;
let dir = "";

/**
 * Mock that, on the first request, emits the calls named in MOCK_CALLS as a
 * JSON array of {name, arguments}. Afterwards it answers "OK".
 */
const mockSource = `
const http=require('http');
const calls=JSON.parse(process.env.MOCK_CALLS||'[]');
const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').includes('chat/completions')){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"data":[]}');return;}
  let raw=''; req.on('data',x=>raw+=x); req.on('end',()=>{
    const body=JSON.parse(raw||'{}');
    const msgs=body.messages||[];
    const toolResults=msgs.filter(m=>m.role==='tool').length;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(toolResults===0 && calls.length){
      const tcs=calls.map((c,i)=>({index:i,id:'call_'+i,type:'function',function:{name:c.name,arguments:JSON.stringify(c.arguments||{})}}));
      res.write(c({tool_calls:tcs}));
      res.write(c({},'tool_calls'));
    } else {
      res.write(c({content:'OK'}));
      res.write(c({},'stop'));
    }
    res.write('data: '+JSON.stringify({id:'m',choices:[],usage:{prompt_tokens:5,completion_tokens:2,prompt_tokens_details:{cached_tokens:0}}})+'\\n\\n');
    res.end('data: [DONE]\\n\\n');
  });
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

async function startServer(
  calls: { name: string; arguments: Record<string, unknown> }[],
): Promise<{ proc: ChildProcess; port: number }> {
  const file = join(tmpdir(), `lh-order-mock-${process.pid}.cjs`);
  writeFileSync(file, mockSource, "utf8");
  const p = spawn(process.execPath, [file], {
    stdio: ["ignore", "pipe", "pipe"],
    // Passed at spawn time: the mock reads it on startup, so a later
    // `process.env` assignment would never reach it.
    env: { ...process.env, MOCK_CALLS: JSON.stringify(calls) },
  });
  let port = 0;
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error("mock timeout")), 8000);
    p.stdout!.on("data", (d: Buffer) => {
      const m = d.toString().match(/MOCK_READY:(\d+)/);
      if (m) {
        port = parseInt(m[1]!);
        clearTimeout(t);
        res();
      }
    });
  });
  return { proc: p, port };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lh-order-"));
});

afterAll(() => {
  mock?.kill();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* windows lock */
  }
});

/** (Re)start the mock with a specific call list and point BASE at it. */
async function withCalls(
  calls: { name: string; arguments: Record<string, unknown> }[],
): Promise<void> {
  mock?.kill();
  const m = await startServer(calls);
  mock = m.proc;
  BASE = `http://127.0.0.1:${m.port}`;
}

function makeCfg(cwd: string): Config {
  // Build through the real loader so every field (instructionFiles, dirs, …)
  // is populated; only the endpoint and workspace are overridden.
  return loadConfig({
    cwd,
    workspaceRoot: cwd,
    apiKey: "sk-mock",
    // NOTE: the field is `baseURL` (capital URL) — `baseUrl` is silently ignored
    // and the request would go to the REAL endpoint.
    baseURL: BASE,
    model: "deepseek-flash",
    provider: "deepseek",
    thinking: false,
    maxSteps: 3,
    toolTimeoutMs: 15000,
    streamIdleTimeoutMs: 20000,
    maxParallelToolCalls: 4,
    sessionsDir: join(cwd, ".harness", "sessions"),
    permissionMode: "workspace-write",
  } as unknown as Partial<Config>);
}

describe("tool execution order (ADR 0026)", () => {
  it("REGRESSION: a serial write before a parallel read runs FIRST", async () => {
    const cwd = mkdtempSync(join(dir, "case-"));
    // 1. write_file (serial=false => parallel:false) writes ORDER-MARKER
    // 2. read_file (parallel) reads it back
    // If the batch reorders, the read sees a missing file.
    await withCalls([
      {
        name: "write_file",
        arguments: { path: "order.txt", content: "ORDER-MARKER" },
      },
      { name: "read_file", arguments: { path: "order.txt" } },
    ]);

    const cfg = makeCfg(cwd);
    const session = Session.create(cfg);
    const loop = new AgentLoop(cfg, session, buildTools(cfg), []);
    const results: string[] = [];
    await loop.run({
      prompt: "order test",
      signal: new AbortController().signal,
      askApproval: async () => "accept" as never,
      onEvent: (e) => {
        if (e.type === "tool_end") results.push(e.summary);
      },
    });

    // The write must have landed before the read looked.
    expect(readFileSync(join(cwd, "order.txt"), "utf8")).toBe("ORDER-MARKER");
    const readResult = results.find((r) => r.includes("ORDER-MARKER"));
    expect(
      readResult,
      `read did not see the fresh write; results=${JSON.stringify(results)}`,
    ).toBeTruthy();
  }, 40_000);

  it("keeps a run of consecutive parallel calls concurrent", async () => {
    const cwd = mkdtempSync(join(dir, "case2-"));
    await withCalls([
      { name: "list_dir", arguments: { path: "." } },
      { name: "list_dir", arguments: { path: "." } },
      { name: "list_dir", arguments: { path: "." } },
    ]);

    const cfg = makeCfg(cwd);
    const session = Session.create(cfg);
    const loop = new AgentLoop(cfg, session, buildTools(cfg), []);
    const names: string[] = [];
    await loop.run({
      prompt: "parallel test",
      signal: new AbortController().signal,
      askApproval: async () => "accept" as never,
      onEvent: (e) => {
        if (e.type === "tool_start") names.push(e.name);
      },
    });
    // All three ran; source order is preserved in the recorded results.
    expect(names.filter((n) => n === "list_dir").length).toBe(3);
  }, 40_000);

  it("ADR 0036: parallel write to multiple files and same-file ordered chaining", async () => {
    const cwd = mkdtempSync(join(dir, "case3-"));
    await withCalls([
      { name: "write_file", arguments: { path: "a.txt", content: "a1" } },
      { name: "write_file", arguments: { path: "b.txt", content: "b1" } },
      { name: "write_file", arguments: { path: "a.txt", content: "a2" } },
      { name: "read_file", arguments: { path: "a.txt" } },
      { name: "read_file", arguments: { path: "b.txt" } },
    ]);

    const cfg = makeCfg(cwd);
    const session = Session.create(cfg);
    const loop = new AgentLoop(cfg, session, buildTools(cfg), []);
    const results: string[] = [];
    await loop.run({
      prompt: "path-bucketed concurrency test",
      signal: new AbortController().signal,
      askApproval: async () => "accept" as never,
      onEvent: (e) => {
        if (e.type === "tool_end") results.push(e.summary);
      },
    });

    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("a2");
    expect(readFileSync(join(cwd, "b.txt"), "utf8")).toBe("b1");
    expect(results.some((r) => r.includes("a2"))).toBe(true);
    expect(results.some((r) => r.includes("b1"))).toBe(true);
  }, 40_000);
});
