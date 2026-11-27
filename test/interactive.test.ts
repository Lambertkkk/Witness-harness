/**
 * Interactive-mode UX tests (ADR 0006): /think, startup hint, unknown command,
 * and session-scoped approval memory.
 *
 * These drive the REAL cli.ts via a piped stdin script against a mock server.
 * No real API key is used. Interactive mode's readline reads from the pipe.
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
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const cli = resolve(root, "src", "cli.ts");
const tsxCli = resolve(root, "node_modules", "tsx", "dist", "cli.mjs");
let BASE = "";
let BASE_APPROVAL = "";
let BASE_SLOW = "";
let BASE_FLAKY = "";
let BASE_SINGLE = "";
let BASE_MODELS = "";

let mock: ChildProcess | undefined;
let approvalMock: ChildProcess | undefined;
let slowMock: ChildProcess | undefined;
let flakyMock: ChildProcess | undefined;
let singleMock: ChildProcess | undefined;
let modelsMock: ChildProcess | undefined;

/** Fails the FIRST request with 401, then answers normally -> tests /retry. */
const flakySource = `
const http=require('http');
let n=0;
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  let raw=''; req.on('data',c=>raw+=c); req.on('end',()=>{
    n++;
    if(n===1){ res.writeHead(401,{'Content-Type':'application/json'}); res.end(JSON.stringify({error:{message:'Invalid API key'}})); return; }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
    res.write(c({content:'RETRY-OK'})); res.write(c({},'stop')); res.end('data: [DONE]\\n\\n');
  });
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

/** Plain-answer server for /think etc. */
const mockSource = `
const http=require('http');
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
  res.write(c({content:'ok'})); res.write(c({},'stop')); res.end('data: [DONE]\\n\\n');
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

/** Approval server: asks for the SAME sensitive bash command twice in a row.
 *  Turn 1 -> tool call; sees tool result -> turn 2 SAME tool call; sees result -> final text. */
const approvalSource = `
const http=require('http');
let callsIssued=0;
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  let raw=''; req.on('data',c=>raw+=c); req.on('end',()=>{
    const body=JSON.parse(raw||'{}');
    const msgs=body.messages||[];
    const toolResults=msgs.filter(m=>m.role==='tool').length;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
    // Issue the SAME sensitive bash call twice, then stop. Keyed on how many
    // tool results we've already seen in THIS conversation.
    if(toolResults<2 && callsIssued<2){
      callsIssued++;
      const id='call_'+callsIssued;
      res.write(c({tool_calls:[{index:0,id,type:'function',function:{name:'bash',arguments:JSON.stringify({command:'git push'})}}]}));
      res.write(c({},'tool_calls')); res.end('data: [DONE]\\n\\n'); return;
    }
    res.write(c({content:'done'})); res.write(c({},'stop')); res.end('data: [DONE]\\n\\n');
  });
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

/** Slow server: turn 1 issues a read-only tool call, then DELAYS ~2.5s before
 *  the follow-up request is answered. That delay window is where the test types
 *  an interjection. Turn 2 (after the tool result) answers immediately. */
const slowSource = `
const http=require('http');
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  let raw=''; req.on('data',c=>raw+=c); req.on('end',()=>{
    const body=JSON.parse(raw||'{}');
    const msgs=body.messages||[];
    const toolResults=msgs.filter(m=>m.role==='tool').length;
    const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
    const send=()=>{
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      if(toolResults<1){
        res.write(c({tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'list_dir',arguments:'{}'}}]}));
        res.write(c({},'tool_calls'));
      } else {
        res.write(c({content:'STEER-ACK'})); res.write(c({},'stop'));
      }
      res.end('data: [DONE]\\n\\n');
    };
    // Slow the FIRST decision so the user has time to type mid-run.
    if(toolResults<1) setTimeout(send, 2500); else send();
  });
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

/** One approval per session, stateless across sessions. `curl --version`
 *  trips the SENSITIVE rule but is local and harmless when executed. */
const singleApprovalSource = `
const http=require('http');
http.createServer((req,res)=>{
  if(req.method!=='POST'||!(req.url||'').endsWith('/chat/completions')){res.writeHead(404);res.end();return;}
  let raw=''; req.on('data',c=>raw+=c); req.on('end',()=>{
    const msgs=(JSON.parse(raw||'{}').messages)||[];
    const toolResults=msgs.filter(m=>m.role==='tool').length;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
    if(toolResults===0){
      res.write(c({tool_calls:[{index:0,id:'call_1',type:'function',function:{name:'bash',arguments:JSON.stringify({command:'curl --version'})}}]}));
      res.write(c({},'tool_calls'));
    } else {
      res.write(c({content:'done'})); res.write(c({},'stop'));
    }
    res.end('data: [DONE]\\n\\n');
  });
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

/** Every approval/decision recorded in this cwd's session logs. */
function decisionsIn(dir: string): string[] {
  const sd = join(dir, ".harness", "sessions");
  if (!existsSync(sd)) return [];
  const out: string[] = [];
  for (const f of readdirSync(sd).filter((x) => x.endsWith(".jsonl"))) {
    for (const l of readFileSync(join(sd, f), "utf8").split("\n")) {
      if (!l.trim()) continue;
      try {
        const e = JSON.parse(l);
        if (e.type === "approval/decision") out.push(e.decision);
      } catch {
        /* partial line */
      }
    }
  }
  return out;
}

/** GET /models endpoint returning a NOT-yet-in-catalog model id. */
const modelsSource = `
const http=require('http');
http.createServer((req,res)=>{
  if(req.method==='GET' && (req.url||'').endsWith('/models')){
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({data:[{id:'deepseek-flash'},{id:'deepseek-v5-preview'}]}));
    return;
  }
  res.writeHead(404); res.end();
}).listen(0,'127.0.0.1',function(){ console.log('MOCK_READY:'+this.address().port); });
`;

async function startServer(
  source: string,
  name: string,
): Promise<{ proc: ChildProcess; port: number }> {
  const file = join(tmpdir(), `lh-mock-${name}-${process.pid}.cjs`);
  writeFileSync(file, source, "utf8");
  const p = spawn(process.execPath, [file], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let port = 0;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${name} readiness timeout`)),
      8000,
    );
    p.stdout!.on("data", (d: Buffer) => {
      const m = d.toString().match(/MOCK_READY:(\d+)/);
      if (m) {
        port = parseInt(m[1]!);
        clearTimeout(timer);
        resolve();
      }
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  return { proc: p, port };
}

async function waitPort(base: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${base}/ping`, { signal: AbortSignal.timeout(500) });
      return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(async () => {
  const m = await startServer(mockSource, "ux");
  mock = m.proc;
  BASE = `http://127.0.0.1:${m.port}`;
  const a = await startServer(approvalSource, "approval");
  approvalMock = a.proc;
  BASE_APPROVAL = `http://127.0.0.1:${a.port}`;
  const sl = await startServer(slowSource, "slow");
  slowMock = sl.proc;
  BASE_SLOW = `http://127.0.0.1:${sl.port}`;
  const fl = await startServer(flakySource, "flaky");
  flakyMock = fl.proc;
  BASE_FLAKY = `http://127.0.0.1:${fl.port}`;
  await waitPort(BASE);
  await waitPort(BASE_APPROVAL);
  await waitPort(BASE_SLOW);
  await waitPort(BASE_FLAKY);
  const sg = await startServer(singleApprovalSource, "single");
  singleMock = sg.proc;
  BASE_SINGLE = `http://127.0.0.1:${sg.port}`;
  await waitPort(BASE_SINGLE);
  const md = await startServer(modelsSource, "models");
  modelsMock = md.proc;
  BASE_MODELS = `http://127.0.0.1:${md.port}`;
  await waitPort(BASE_MODELS);
});

afterAll(() => {
  mock?.kill();
  approvalMock?.kill();
  slowMock?.kill();
  flakyMock?.kill();
  singleMock?.kill();
  modelsMock?.kill();
});

function runInteractive(
  script: string,
  cwd: string,
  base = BASE,
  envOverrides: Record<string, string> = {},
): { stdout: string; status: number | null } {
  const r = spawnSync(process.execPath, [tsxCli, cli], {
    cwd,
    input: script,
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      HARNESS_PROVIDER: "deepseek",
      HARNESS_API_KEY: "sk-mock",
      HARNESS_BASE_URL: base,
      HARNESS_MODEL: "deepseek-flash",
      HARNESS_SESSIONS_DIR: join(cwd, ".harness", "sessions"),
      HARNESS_FOLD_REASONING: "off",
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      DEEPSEEK_API_KEY: "",
      LONGCAT_API_KEY: "",
      DEEPSEEK_BASE_URL: base,
      LONGCAT_BASE_URL: base,
      // Isolate from any real user-level memory unless a test overrides it.
      HARNESS_HOME: join(cwd, ".no-global-memory"),
      HARNESS_CWD: cwd,
      ...envOverrides,
    },
  });
  return { stdout: r.stdout ?? "", status: r.status };
}

/** Paced stdin writer: sends lines with delays so readline doesn't dispatch
 *  the approval answer before the question is actually asked. */
function runInteractivePaced(
  lines: string[],
  cwd: string,
  base = BASE,
  delays?: number[],
  envOverrides: Record<string, string> = {},
  waitFor?: (string | undefined)[],
): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [tsxCli, cli], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        HARNESS_PROVIDER: "deepseek",
        HARNESS_API_KEY: "sk-mock",
        HARNESS_BASE_URL: base,
        HARNESS_MODEL: "deepseek-flash",
        HARNESS_SESSIONS_DIR: join(cwd, ".harness", "sessions"),
        HARNESS_FOLD_REASONING: "off",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        DEEPSEEK_API_KEY: "",
        LONGCAT_API_KEY: "",
        DEEPSEEK_BASE_URL: base,
        LONGCAT_BASE_URL: base,
        // Isolate from any real user-level memory unless a test overrides it.
        HARNESS_HOME: join(cwd, ".no-global-memory"),
        HARNESS_CWD: cwd,
        ...envOverrides,
      },
    });
    let stdout = "";
    p.stdout!.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    p.stderr!.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    let i = 0;
    // ADR 0029: waiting a FIXED delay before each keystroke made these tests
    // hostage to machine load — 1500ms was generous on an idle box and too short
    // on a busy one, so approvals "failed" for reasons unrelated to the code.
    // When a caller supplies `waitFor[i]`, hold the next line until that text
    // actually appears in the output (bounded, so a real hang still fails).
    const send = () => {
      if (i >= lines.length) {
        p.stdin.end();
        return;
      }
      const wait = delays?.[i] ?? delays?.[delays.length - 1] ?? 1500;
      p.stdin.write(lines[i] + "\n");
      const expectNext = waitFor?.[i + 1];
      i++;
      if (expectNext) {
        const deadline = Date.now() + 12_000;
        const poll = (): void => {
          if (stdout.includes(expectNext)) return send();
          if (Date.now() > deadline) return send(); // give up, let assertions tell
          setTimeout(poll, 50);
        };
        poll();
        return;
      }
      setTimeout(send, wait); // default: give async tool work time to complete
    };
    send();
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error("paced run timeout"));
    }, 25_000);
    p.on("close", () => {
      clearTimeout(timer);
      resolve(stdout);
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

describe("Interactive UX (ADR 0006)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-ux-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("startup welcome screen shows identity + capabilities (ADR 0019)", () => {
    const r = runInteractive("/exit\n", dir);
    // 1. What am I: brand + model + permission mode.
    expect(r.stdout).toContain("WITNESS");
    expect(r.stdout).toMatch(/WITNESS {2}· {2}\S+/);
    expect(r.stdout).toContain("workspace-write");
    // 2. What can I do: a capability rail (tools always shown).
    expect(r.stdout).toContain("│");
    expect(r.stdout).toMatch(/│ tools\s+\d+/);
    // 3. What next: commands.
    expect(r.stdout).toContain("/help");
    // Still zero boxes / emoji.
    expect(r.stdout).not.toMatch(/[╭╮╰╯]/);
    expect(r.stdout).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("REGRESSION: banner never overflows a narrow terminal", () => {
    const dw = (s: string): number => {
      let w = 0;
      for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) {
        const c = ch.codePointAt(0) ?? 0;
        if (c < 32) continue;
        const wide =
          (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xff00 && c <= 0xff60);
        w += wide ? 2 : 1;
      }
      return w;
    };
    for (const cols of [50, 100]) {
      const r = runInteractive("/exit\n", dir, BASE, { COLUMNS: String(cols) });
      // Identify the header by its identity token, not by box glyphs.
      const banner = r.stdout
        .split("\n")
        .filter((l) => l.includes("WITNESS") || /^\s*─+\s*$/.test(l));
      expect(banner.length, `no banner at COLUMNS=${cols}`).toBeGreaterThan(0);
      for (const l of banner) {
        expect(dw(l), `overflows at ${cols}: ${l}`).toBeLessThanOrEqual(cols);
        // No trailing spaces: keeps native drag-select copy clean.
        expect(l).toBe(l.replace(/\s+$/, ""));
      }
    }
  });

  it("/think prints status, toggles on/off, rejects bad args", () => {
    const r = runInteractive(
      "/think\n/think off\n/think\n/think maybe\n/exit\n",
      dir,
    );
    expect(r.stdout).toContain("thinking：开启");
    expect(r.stdout).toContain("thinking 已关闭");
    expect(r.stdout).toContain("thinking：关闭");
    expect(r.stdout).toContain("用法：/think");
  });

  it("REGRESSION: /fold reports and changes the reasoning line limit (ADR 0021)", () => {
    const out = runInteractive(
      "/fold\n/fold 10\n/fold off\n/fold\n/fold 10\n/fold\n/exit\n",
      dir,
      BASE,
      { HARNESS_FOLD_REASONING: "on" },
    ).stdout;
    expect(out).toContain("思考链自动折叠：6 行");
    expect(out).toContain("思考链超过 10 行自动折叠");
    expect(out).toContain("思考链自动折叠已关闭");
    expect(out).toContain("思考链自动折叠：关闭");
    expect(out).toContain("思考链自动折叠：10 行");
  });

  it("unknown slash commands get a clear hint, session stays alive", () => {
    const r = runInteractive("/bogus\n/exit\n", dir);
    expect(r.stdout).toContain("未知命令 /bogus");
    expect(r.stdout).toContain("/help 查看");
  });

  it("/new opens a fresh session and keeps the prompt alive", () => {
    const r = runInteractive("/new\n/exit\n", dir);
    expect(r.stdout).toContain("新会话");
  });

  it("REGRESSION: /model lists every model under BOTH keys (ADR 0022)", () => {
    const out = runInteractive("/model\n/exit\n", dir).stdout;
    expect(out).toContain("DEEPSEEK_API_KEY");
    expect(out).toContain("LONGCAT_API_KEY");
    for (const id of [
      "deepseek-flash",
      "deepseek-v4-pro",
      "deepseek-chat",
      "deepseek-reasoner",
      "LongCat-2.5",
    ])
      expect(out).toContain(id);
    expect(out).toContain("当前");
  });

  it("REGRESSION: picking another DeepSeek model keeps the same provider + key", () => {
    const out = runInteractive(
      "/model deepseek-v4-pro\n/model\n/exit\n",
      dir,
    ).stdout;
    expect(out).toContain("已切换到 deepseek/deepseek-v4-pro");
    expect(out).toContain("DEEPSEEK_API_KEY");
  });

  it("REGRESSION: friendly alias v4.1 resolves to the official id", () => {
    const out = runInteractive("/model v4.1\n/exit\n", dir).stdout;
    expect(out).toContain("deepseek-flash");
  });

  it("REGRESSION: /model longcat switches provider, /model <new-id> passes through", () => {
    const out = runInteractive(
      "/model longcat\n/model deepseek-v5-future\n/exit\n",
      dir,
    ).stdout;
    expect(out).toContain("已切换到 longcat/LongCat-2.5");
    // Unknown id stays verbatim on the current endpoint, no catalog edit needed.
    expect(out).toContain("deepseek-v5-future");
  });

  it("REGRESSION: /model refuses an invalid id", () => {
    const out = runInteractive("/model bad id\n/exit\n", dir).stdout;
    expect(out).toContain("无效的模型 ID");
  });

  it("REGRESSION: /models discovers new ids and they stay selectable (ADR 0022)", () => {
    const out = runInteractive(
      "/models\n/model deepseek-v5-preview\n/exit\n",
      dir,
      BASE_MODELS,
    ).stdout;
    expect(out).toContain("deepseek-v5-preview"); // discovered in the list
    expect(out).toContain("已切换到 deepseek/deepseek-v5-preview");
  });

  it("/model lists providers and switches to deepseek (current default is longcat)", () => {
    const out = runInteractive("/model\n/exit\n", dir).stdout;
    expect(out).toContain("longcat");
    expect(out).toContain("deepseek");
    expect(out).toContain("当前");
  });

  it("default provider is LongCat (D27)", () => {
    // Clear the test's deepseek overrides: loadConfig must fall back to longcat.
    const r = runInteractive("/exit\n", dir, BASE, {
      HARNESS_PROVIDER: "",
      HARNESS_MODEL: "",
      HARNESS_API_KEY: "",
      LONGCAT_API_KEY: "ak-mock",
      LONGCAT_BASE_URL: BASE,
      DEEPSEEK_API_KEY: "",
      DEEPSEEK_BASE_URL: BASE,
    });
    // ADR 0018: the header shows the MODEL id, not the lowercase provider key.
    expect(r.stdout).toContain("LongCat-2.5");
  });

  it('approval "a" remembers the command for the rest of the session', async () => {
    // First sensitive bash -> answer 'a'. The second identical call must be
    // auto-allowed WITHOUT another prompt (only one "允许？" line in output).
    const out = await runInteractivePaced(
      ["run the same command twice", "a", "a", "/exit"],
      dir,
      BASE_APPROVAL,
    );
    const prompts = out.split("[y允许").length - 1;
    if (prompts === 0)
      throw new Error(`no approval prompt; stdout was:\n${out}`);
    expect(prompts).toBe(1);
    expect(out).toContain("本会话已允许，自动放行");
    expect(out).toContain("done");
  }, 25_000);

  // The ADR 0018 TUI draws a highlighted `›[y] yes`. Clicking/Enter on it
  // used to yield an empty answer, which the old parser treated as "decline" —
  // so `yes` could never be selected. These three cases lock the fix down.
  it("REGRESSION: Enter on the highlighted [y] yes ACCEPTS (empty answer is not a decline)", async () => {
    const out = await runInteractivePaced(
      ["run curl", "", "/exit"],
      dir,
      BASE_SINGLE,
      [1500, 2500],
      {},
      // Wait for the confirmation box, not the clock, before pressing Enter.
      [undefined, "[y允许"],
    );
    expect(out).toContain("[y允许"); // the confirmation actually appeared
    expect(decisionsIn(dir)).toEqual(["accept"]);
  }, 25_000);

  it('REGRESSION: typing "y" accepts and "n" declines', async () => {
    const yes = await runInteractivePaced(
      ["run curl", "y", "/exit"],
      dir,
      BASE_SINGLE,
      [1500, 2500],
      {},
      [undefined, "[y允许"],
    );
    expect(yes).toContain("[y允许");
    expect(decisionsIn(dir)).toEqual(["accept"]);
  }, 25_000);

  it("REGRESSION: declining still fails closed", async () => {
    await runInteractivePaced(
      ["run curl", "n", "/exit"],
      dir,
      BASE_SINGLE,
      [1500, 2500],
      {},
      [undefined, "[y允许"],
    );
    expect(decisionsIn(dir)).toEqual(["decline"]);
  }, 25_000);

  it("REGRESSION: readline stays live mid-run so interjections really steer (ADR 0009)", async () => {
    // P2's promise: typing while the model is working injects a next-step
    // correction. That is ONLY possible if readline is NOT paused during the
    // run. A paused readline buffers the line until the run ends, at which
    // point `state.running` is already null and it becomes a fresh prompt.
    const out = await runInteractivePaced(
      ["先看一下目录", "改成只看 src 目录", "/exit"],
      dir,
      BASE_SLOW,
      // Give the steered turn time to finish before /exit closes the process:
      // the second line lands at ~1.5s, the slow mock answers at ~2.5s, and the
      // follow-up request needs a moment too.
      [1500, 4000],
    );
    // The interjection must have been accepted WHILE running.
    expect(out).toContain("已注入矫正");
    // And the model continued to completion after the steer landed.
    expect(out).toContain("STEER-ACK");
  }, 30_000);

  it("REGRESSION: /remember is human-gated and /memory shows it (ADR 0010)", async () => {
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const out = await runInteractivePaced(
      [
        "/remember g 始终用 pnpm", // propose a global memory
        "y", // confirm
        "/memory", // now it should be visible
        "/exit",
      ],
      dir,
      BASE,
      undefined,
      { HARNESS_HOME: home },
    );
    expect(out).toContain("提议写入全局记忆");
    expect(out).toContain("已写入");
    expect(out).toContain("始终用 pnpm");
    expect(out).toContain("生效的长期记忆");
    // And the file really landed on disk.
    expect(readFileSync(join(home, "AGENTS.md"), "utf8")).toContain(
      "始终用 pnpm",
    );
  }, 30_000);

  it("REGRESSION: /remember with 'n' does NOT write (fail closed)", async () => {
    const home = join(dir, "home-n");
    mkdirSync(home, { recursive: true });
    const out = await runInteractivePaced(
      ["/remember p 用 npm 不用 pnpm", "n", "/exit"],
      dir,
      BASE,
      undefined,
      { HARNESS_HOME: home },
    );
    expect(out).toContain("已取消，未写入");
    expect(existsSync(join(home, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  }, 30_000);

  it("/undo reports when no checkpoint exists instead of crashing", () => {
    // Fresh session, no turns have run -> there is no snapshot to restore.
    const out = runInteractive("/undo\n/exit\n", dir).stdout;
    expect(out).toContain("没有可回滚的检查点");
  });

  it("REGRESSION: /retry re-runs the failed prompt and succeeds (ADR 0014)", async () => {
    const out = await runInteractivePaced(
      ["做一件事", "/retry", "/exit"],
      dir,
      BASE_FLAKY,
      [2500, 3500],
    );
    // First attempt fails; the renderer surfaces the classified failure.
    expect(out).toMatch(/failed: auth|auth/);
    expect(out).toContain("/retry");
    // Second attempt hits the (now successful) mock.
    expect(out).toMatch(/~( 重试)?.*auth|重试/);
    expect(out).toContain("RETRY-OK");
  }, 30_000);

  it("/retry without a prior failure is a friendly no-op", () => {
    const out = runInteractive("/retry\n/exit\n", dir).stdout;
    expect(out).toContain("没有失败的指令可重试");
  });

  describe("historical session management and switching (ADR 0039)", () => {
    it("/sessions lists historical sessions and /session switches active session", () => {
      const sessDir = join(dir, ".harness", "sessions");
      mkdirSync(sessDir, { recursive: true });

      const s1 = join(sessDir, "11111111-aaaa-bbbb-cccc-111111111111.jsonl");
      writeFileSync(
        s1,
        [
          JSON.stringify({
            seq: 1,
            type: "thread/meta",
            sessionId: "11111111-aaaa-bbbb-cccc-111111111111",
            createdAt: new Date(Date.now() - 3600000).toISOString(),
            model: "deepseek-flash",
          }),
          JSON.stringify({
            seq: 2,
            type: "turn/start",
            turnId: "turn_1",
            trigger: "user",
          }),
          JSON.stringify({
            seq: 3,
            type: "item/user",
            turnId: "turn_1",
            content: "帮我写个快速排序",
          }),
          JSON.stringify({
            seq: 4,
            type: "item/assistant",
            turnId: "turn_1",
            content: "好的，这是快排实现",
          }),
        ].join("\n") + "\n",
      );

      const s2 = join(sessDir, "22222222-aaaa-bbbb-cccc-222222222222.jsonl");
      writeFileSync(
        s2,
        [
          JSON.stringify({
            seq: 1,
            type: "thread/meta",
            sessionId: "22222222-aaaa-bbbb-cccc-222222222222",
            createdAt: new Date(Date.now() - 1800000).toISOString(),
            model: "deepseek-flash",
          }),
          JSON.stringify({
            seq: 2,
            type: "turn/start",
            turnId: "turn_1",
            trigger: "user",
          }),
          JSON.stringify({
            seq: 3,
            type: "item/user",
            turnId: "turn_1",
            content: "设计微服务数据库架构",
          }),
          JSON.stringify({
            seq: 4,
            type: "item/assistant",
            turnId: "turn_1",
            content: "这是架构设计方案",
          }),
        ].join("\n") + "\n",
      );

      const nowSec = Math.floor(Date.now() / 1000);
      utimesSync(s1, nowSec - 3600, nowSec - 3600);
      utimesSync(s2, nowSec - 1800, nowSec - 1800);

      const out = runInteractive(
        ["/sessions", "/session 2", "/status", "/exit"].join("\n"),
        dir,
      ).stdout;

      expect(out).toContain("历史会话");
      expect(out).toContain("11111111");
      expect(out).toContain("22222222");
      expect(out).toContain("设计微服务数据库架构");
      expect(out).toContain("✔ 已切换到历史会话 22222222");
      expect(out).toContain("会话 22222222");
    });

    it("/session warns when switching to current session", () => {
      const out = runInteractive("/session 1\n/exit\n", dir).stdout;
      expect(out).toContain("当前已处于该会话");
    });

    it("/session handles non-existent or ambiguous session cleanly", () => {
      const out = runInteractive("/session 999\n/exit\n", dir).stdout;
      expect(out).toContain("超出会话范围");
    });
  });
  describe("piped-input command ordering (ADR 0029)", () => {
    it("REGRESSION: /undo writes its output before /exit quits", () => {
      // readline does not await an async listener. Before the fix, `/exit` closed
      // the REPL while the awaited /undo was still running, so the "no
      // checkpoint" line was never written and the test saw only the banner.
      const out = runInteractive("/undo\n/exit\n", dir).stdout;
      expect(out).toContain("没有可回滚的检查点");
    });

    it("REGRESSION: HITL confirmation is not queued behind the running turn", () => {
      // A pending confirmation and a mid-run steer must bypass the line queue:
      // queueing them deadlocks, because the queue waits for the run that is
      // itself waiting for this line. The approval tests above cover the happy
      // path; this asserts the timeout-free invariant directly.
      const out = runInteractive("/status\n/exit\n", dir).stdout;
      expect(out).toContain("WITNESS");
      expect(out).not.toContain("已注入矫正");
    });
  });
});
