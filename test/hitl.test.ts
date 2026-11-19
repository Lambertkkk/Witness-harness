/**
 * HITL approval regression tests over the REAL TTY painter (ADR 0020/0025).
 *
 * The user-reported bug: the `[y] yes` option could not be picked — the 90ms
 * heartbeat repainted the frame (and readline's echoed key) out from under the
 * cursor, so the confirmation looked frozen and the keypress was swallowed.
 *
 * These tests drive cli.ts with HARNESS_TTY=1 against a mock server that emits
 * a SENSITIVE bash call (so `classifyCommand` returns "ask"), then feed a real
 * keystroke and assert on the decision that reaches the model — not on bytes.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const cli = resolve(root, "src", "cli.ts");
const tsxCli = resolve(root, "node_modules", "tsx", "dist", "cli.mjs");

let BASE = "";
let mock: ChildProcess | undefined;

/**
 * Mock that asks for one sensitive bash call on the first turn, then answers.
 * The second request only happens if the tool actually ran, which lets the test
 * distinguish "approved" from "declined" by the recorded tool result.
 */
const mockSource = `
const http=require('http');
const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
http.createServer((req,res)=>{
  const url=req.url||'';
  if(req.method==='POST' && url.includes('chat/completions')){
    let raw=''; req.on('data',x=>raw+=x); req.on('end',()=>{
      const body=JSON.parse(raw||'{}');
      const msgs=body.messages||[];
      // Keyed on the tool RESULT already present, not on a request counter:
      // preflight/retry requests would otherwise consume the first turn.
      const toolResults=msgs.filter(m=>m.role==='tool').length;
      // The user's prompt is the first non-system message; msgs[0] is the
      // system prompt, so reading msgs[0] never matched the test markers.
      const userText=msgs.filter(m=>m.role==='user').map(m=>String(m.content||'')).join(' ');
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      if(toolResults===0){
        // A SENSITIVE command -> classifyCommand() returns "ask".
        // The prompt can force a very long command (LONG) to make the confirm
        // block wrap over many rows, which is what the user's screenshot showed.
        const pad = userText.includes('LONG') ? 'x'.repeat(600) : '';
        const cmd = 'git push origin main' + (pad ? ' && echo ' + pad : '');
        const tc={index:0,id:'call_1',type:'function',function:{name:'bash',arguments:JSON.stringify({command:cmd})}};
        res.write(c({tool_calls:[tc]}));
        res.write(c({},'tool_calls'));
      } else if(userText.includes('MULTI') && toolResults < 2){
        // A SECOND sensitive call, only when the prompt opted in. Read from the
        // REQUEST (not process.env) because the mock is a separate long-lived
        // process: env vars set later in the test would never reach it.
        const n=toolResults+1;
        const tc={index:0,id:'call_'+n,type:'function',function:{name:'bash',arguments:JSON.stringify({command:'git push origin main #'+n})}};
        res.write(c({tool_calls:[tc]}));
        res.write(c({},'tool_calls'));
      } else {
        res.write(c({content:'DONE-MARKER'}));
        res.write(c({},'stop'));
      }      res.write('data: '+JSON.stringify({id:'m',choices:[],usage:{prompt_tokens:11,completion_tokens:3,prompt_tokens_details:{cached_tokens:0}}})+'\\n\\n');
      res.end('data: [DONE]\\n\\n');
    });
    return;
  }
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({data:[]}));
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

async function startServer(
  source: string,
  name: string,
): Promise<{ proc: ChildProcess; port: number }> {
  const file = join(tmpdir(), `lh-hitl-${name}-${process.pid}.cjs`);
  writeFileSync(file, source, "utf8");
  const p = spawn(process.execPath, [file], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let port = 0;
  await new Promise<void>((res, rej) => {
    const timer = setTimeout(
      () => rej(new Error(`${name} readiness timeout`)),
      8000,
    );
    p.stdout!.on("data", (d: Buffer) => {
      const m = d.toString().match(/MOCK_READY:(\d+)/);
      if (m) {
        port = parseInt(m[1]!);
        clearTimeout(timer);
        res();
      }
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      rej(e);
    });
  });
  return { proc: p, port };
}

let dir = "";

beforeAll(async () => {
  const m = await startServer(mockSource, "confirm");
  mock = m.proc;
  BASE = `http://127.0.0.1:${m.port}`;
});

afterAll(() => mock?.kill());

const live: ChildProcess[] = [];
afterEach(() => {
  for (const p of live.splice(0)) {
    try {
      p.kill();
    } catch {
      /* already gone */
    }
  }
});

/** Read the session log and return the recorded approval decisions. */
function decisions(cwd: string): string[] {
  const sdir = join(cwd, ".harness", "sessions");
  try {
    const files = readdirSync(sdir).filter((f) => f.endsWith(".jsonl"));
    const out: string[] = [];
    for (const f of files) {
      for (const line of readFileSync(join(sdir, f), "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e.type === "approval/decision") out.push(e.decision);
        } catch {
          /* partial line */
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Start the CLI, wait for the confirmation to appear, then send `keys`.
 * Resolves once the process exits or the timeout fires.
 */
function runWithKeys(
  keys: string[],
  opts: { delayMs?: number; prompt?: string } = {},
): Promise<{ stdout: string; stderr: string; cwd: string }> {
  dir = mkdtempSync(join(tmpdir(), "lh-hitl-"));
  const cwd = dir;
  return new Promise((res) => {
    const p = spawn(process.execPath, [tsxCli, cli], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        HARNESS_PROVIDER: "deepseek",
        HARNESS_API_KEY: "sk-mock",
        HARNESS_BASE_URL: BASE,
        HARNESS_MODEL: "deepseek-flash",
        HARNESS_SESSIONS_DIR: join(cwd, ".harness", "sessions"),
        HARNESS_FOLD_REASONING: "off",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        DEEPSEEK_API_KEY: "",
        LONGCAT_API_KEY: "",
        DEEPSEEK_BASE_URL: BASE,
        LONGCAT_BASE_URL: BASE,
        HARNESS_HOME: join(cwd, ".no-global-memory"),
        HARNESS_CWD: cwd,
        HARNESS_TTY: "1",
        COLUMNS: "100",
        // Auto-approve nothing: workspace-write asks on sensitive commands.
        HARNESS_PERMISSION_MODE: "workspace-write",
      },
    });
    live.push(p);
    let stdout = "";
    let stderr = "";
    p.stdout!.on("data", (d: Buffer) => (stdout += d.toString()));
    p.stderr!.on("data", (d: Buffer) => (stderr += d.toString()));
    p.stdin.on("error", () => {
      /* EPIPE after exit */
    });

    const send = (s: string) => {
      try {
        p.stdin.write(s);
      } catch {
        /* gone */
      }
    };

    const timers: NodeJS.Timeout[] = [];
    const hard = setTimeout(() => {
      p.kill();
      res({ stdout, stderr, cwd });
    }, 30_000);
    timers.push(hard);

    // Prompt first; the mock asks for approval immediately.
    timers.push(setTimeout(() => send((opts.prompt ?? "run it") + "\n"), 700));
    // Give the confirm block time to appear, then send the decision keys.
    let at = 1800;
    for (const k of keys) {
      timers.push(setTimeout(() => send(k), at));
      at += opts.delayMs ?? 300;
    }
    // Always try to leave cleanly.
    timers.push(
      setTimeout(() => {
        send("/exit\n");
        setTimeout(() => p.kill(), 1200);
      }, at + 2500),
    );

    p.on("close", () => {
      for (const t of timers) clearTimeout(t);
      res({ stdout, stderr, cwd });
    });
  });
}

describe("HITL approval over the TTY painter (ADR 0020)", () => {
  it("REGRESSION: a single `y` approves the command", async () => {
    const r = await runWithKeys(["y"]);
    const d = decisions(r.cwd);
    expect(d).toContain("accept");
  }, 40_000);

  it("a single `n` declines the command", async () => {
    const r = await runWithKeys(["n"]);
    const d = decisions(r.cwd);
    expect(d).toContain("decline");
    expect(d).not.toContain("accept");
  }, 40_000);

  it("`a` approves for the whole session", async () => {
    const r = await runWithKeys(["a"]);
    expect(decisions(r.cwd)).toContain("accept_session");
  }, 40_000);

  it("Enter picks the highlighted option (default: yes)", async () => {
    const r = await runWithKeys(["\r"]);
    expect(decisions(r.cwd)).toContain("accept");
  }, 40_000);

  it("arrow keys move the highlight, so Enter can pick `no`", async () => {
    // Right arrow -> selected 1 (no), then Enter submits.
    const r = await runWithKeys(["\x1b[C", "\r"], { delayMs: 350 });
    const d = decisions(r.cwd);
    expect(d).toContain("decline");
  }, 40_000);

  it("REGRESSION: still selectable when the confirm block wraps many rows", async () => {
    // The user's screenshot: a long command made the confirm block span several
    // terminal rows, so the painter's row math and the key handling disagreed.
    const r = await runWithKeys(["y"], { delayMs: 400, prompt: "LONG please" });
    expect(decisions(r.cwd)).toContain("accept");
  }, 40_000);

  it("REGRESSION: the SECOND confirmation in a session still works", async () => {
    // The screenshot showed several exec blocks before the confirm block, so
    // the N-th approval (after pendingConfirm/lastConfirmAt churn) is the path
    // that actually broke. Two asks, both answered by a single key.
    const r = await runWithKeys(["y", "y"], {
      delayMs: 1600,
      prompt: "MULTI run",
    });
    const d = decisions(r.cwd);
    expect(d.filter((x) => x === "accept").length).toBeGreaterThanOrEqual(2);
  }, 45_000);
});
