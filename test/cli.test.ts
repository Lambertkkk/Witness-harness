/**
 * CLI end-to-end smoke: run the real cli.ts as a child process against a mock
 * DeepSeek SSE server, with DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL injected via
 * env. Proves --json emits parseable JSONL, --print, --sessions and --resume,
 * all without a real API key.
 *
 * IMPORTANT: the mock server runs in its OWN child process. An in-process
 * createServer() would deadlock because spawnSync() blocks vitest's event loop,
 * so the server could never answer the CLI child's HTTP request.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const cli = resolve(root, "src", "cli.ts");
const tsxCli = resolve(root, "node_modules", "tsx", "dist", "cli.mjs");
let BASE = ""; // set after mock server starts

let mock: ChildProcess | undefined;

const mockSource = `
const http=require('http');
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
  res.write(c({content:'CLI-OK'})); res.write(c({},'stop')); res.end('data: [DONE]\\n\\n');
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/ping`, {
        signal: AbortSignal.timeout(500),
      });
      await r.arrayBuffer();
      return; // any response means the socket is listening
    } catch {
      /* not ready */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("mock server did not start");
}

beforeAll(async () => {
  const file = join(tmpdir(), `lh-mock-${process.pid}.cjs`);
  writeFileSync(file, mockSource, "utf8");
  mock = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("mock readiness timeout")),
      8000,
    );
    mock!.stdout!.on("data", (d: Buffer) => {
      const s = d.toString();
      const m = s.match(/MOCK_READY:(\d+)/);
      if (m) {
        BASE = `http://127.0.0.1:${m[1]}`;
        clearTimeout(timer);
        resolve();
      }
    });
    mock!.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  await waitForServer();
});

afterAll(() => {
  mock?.kill();
});

function runCli(
  args: string[],
  cwd: string,
): { stdout: string; stderr: string; status: number | null } {
  const r = spawnSync(process.execPath, [tsxCli, cli, ...args], {
    cwd,
    encoding: "utf8",
    // stdin MUST be closed: the CLI creates readline on process.stdin, and an
    // inherited open pipe makes the child never exit.
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
    env: {
      ...process.env,
      // Generic vars win over any provider-specific ones from the developer's
      // shell, so these tests can NEVER reach a real API endpoint.
      HARNESS_PROVIDER: "deepseek",
      HARNESS_API_KEY: "sk-mock",
      HARNESS_BASE_URL: BASE,
      HARNESS_MODEL: "deepseek-flash",
      // Pin the working dir to the temp fixture: HARNESS_CWD has the highest
      // priority, so the developer's HARNESS_DEFAULT_CWD never leaks in.
      HARNESS_CWD: cwd,
      HARNESS_SESSIONS_DIR: join(cwd, ".harness", "sessions"),
      HARNESS_FOLD_REASONING: "off",
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      // Belt and braces: clear provider keys that might leak in from .env.
      DEEPSEEK_API_KEY: "",
      LONGCAT_API_KEY: "",
      DEEPSEEK_BASE_URL: BASE,
      LONGCAT_BASE_URL: BASE,
    },
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status };
}

describe("CLI E2E (mock server, no real key)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-cli-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("--json emits parseable JSONL event stream with agent_start/agent_end", () => {
    const r = runCli(["--json", "hi"], dir);
    expect(r.status, `stderr: ${r.stderr}`).toBe(0);
    const lines = r.stdout.trim().split("\n").filter(Boolean);
    const events = lines.map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { type: "INVALID", raw: l };
      }
    });
    expect(events.some((e) => e.type === "INVALID")).toBe(false);
    expect(events[0]?.type).toBe("agent_start");
    expect(events.at(-1)?.type).toBe("agent_end");
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => e.delta)
        .join(""),
    ).toBe("CLI-OK");
    expect(r.stdout).not.toMatch(/\x1b\[/);
  });

  it("--print produces plain text answer", () => {
    const r = runCli(["--print", "hi"], dir);
    expect(r.status, `stderr: ${r.stderr}`).toBe(0);
    expect(r.stdout).toContain("CLI-OK");
  });

  it("--sessions lists the session created by a prior run", () => {
    const first = runCli(["--json", "hi"], dir);
    expect(first.status, `stderr: ${first.stderr}`).toBe(0);
    const list = runCli(["--sessions"], dir);
    expect(list.status, `stderr: ${list.stderr}`).toBe(0);
    expect(
      list.stdout.trim().split("\n").filter(Boolean).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("--resume restores an existing session", () => {
    const first = runCli(["--json", "hi"], dir);
    const start = first.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .find((e) => e.type === "agent_start");
    const id = start.sessionId as string;
    expect(id).toBeTruthy();
    const resumed = runCli(["--json", "--resume", id, "again"], dir);
    expect(resumed.status, `stderr: ${resumed.stderr}`).toBe(0);
    const events = resumed.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(events[0]?.type).toBe("agent_start");
    expect(events.at(-1)?.type).toBe("agent_end");
  });

  it("--mode validates permissionMode against canonical enum", () => {
    const invalid = runCli(["--mode", "invalid-mode", "--print", "hi"], dir);
    expect(invalid.status).not.toBe(0);
    const out = invalid.stdout + invalid.stderr;
    expect(out).toContain("无效的 permissionMode「invalid-mode」");
    expect(out).toContain(
      "可选：read-only | workspace-write | danger-full-access",
    );

    const valid = runCli(["--mode", "read-only", "--print", "hi"], dir);
    expect(valid.status, `stderr: ${valid.stderr}`).toBe(0);
  });
});
