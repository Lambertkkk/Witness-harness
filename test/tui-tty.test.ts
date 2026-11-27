/**
 * End-to-end TTY painter regression tests (ADR 0023).
 *
 * These drive the REAL cli.ts with HARNESS_TTY=1 (the in-place painter path
 * over pipes) against a mock OpenAI-compatible SSE server, then replay the
 * collected stdout bytes through the Term emulator in test/helpers/term.ts and
 * assert on the resulting SCREEN STATE — not on frame byte sequences.
 *
 * The core regression: "scrolling up repeats old chat". Every transcript line
 * must exist exactly once across scrollback + screen after a full turn.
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
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Term } from "./helpers/term.js";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const cli = resolve(root, "src", "cli.ts");
const tsxCli = resolve(root, "node_modules", "tsx", "dist", "cli.mjs");
let BASE = "";
let mock: ChildProcess | undefined;

/**
 * Minimal OpenAI-compatible SSE server: streams "TANGO-42 " immediately, waits
 * ~4.5s (FIRST request only, so the `waiting` heartbeat has time to render),
 * then "answer text", a finish chunk, a usage chunk and [DONE]. Follow-up
 * requests answer immediately. Anything not chat/completions gets 200 JSON.
 */
const mockSource = `
const http=require('http');
let delayed=false;
const c=(d,f=null)=>'data: '+JSON.stringify({id:'m',object:'chat.completion.chunk',created:1,model:'deepseek-flash',choices:[{index:0,delta:d,finish_reason:f}]})+'\\n\\n';
http.createServer((req,res)=>{
  const url=req.url||'';
  if(req.method==='POST' && url.includes('chat/completions')){
    let raw=''; req.on('data',x=>raw+=x); req.on('end',()=>{
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      res.write(c({content:'TANGO-42 '}));
      const rest=()=>{
        res.write(c({content:'answer text'}));
        res.write(c({},'stop'));
        res.write('data: '+JSON.stringify({id:'m',choices:[],usage:{prompt_tokens:42,completion_tokens:7,prompt_tokens_details:{cached_tokens:0}}})+'\\n\\n');
        res.end('data: [DONE]\\n\\n');
      };
      if(!delayed){ delayed=true; setTimeout(rest,4500); } else rest();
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
  const file = join(tmpdir(), `lh-mock-${name}-${process.pid}.cjs`);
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

beforeAll(async () => {
  const m = await startServer(mockSource, "tty");
  mock = m.proc;
  BASE = `http://127.0.0.1:${m.port}`;
});

afterAll(() => {
  mock?.kill();
});

/**
 * Spawn the CLI in HARNESS_TTY painter mode over pipes and run one full turn:
 * send `prompt` at ~0.8s, then `/exit` once the streamed answer has landed
 * (normally right around the ~8s mark). Returns all collected stdout bytes.
 */
function runFullTurn(
  prompt: string,
  cwd: string,
  cols: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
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
        // Isolate from any real user-level memory.
        HARNESS_HOME: join(cwd, ".no-global-memory"),
        HARNESS_CWD: cwd,
        // Force the in-place painter path and pin the width.
        HARNESS_TTY: "1",
        COLUMNS: String(cols),
      },
    });
    let stdout = "";
    p.stdout!.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    // Keep stderr out of the painter byte stream; it is diagnostic only.
    let stderr = "";
    p.stderr!.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    p.stdin.on("error", () => {
      /* EPIPE when the process exits before a scheduled write lands */
    });
    const send = (s: string) => {
      try {
        p.stdin.write(s);
      } catch {
        /* process already gone */
      }
    };

    const timers: NodeJS.Timeout[] = [];
    const hard = setTimeout(() => {
      p.kill();
      reject(new Error(`run timed out; stderr was:\n${stderr}`));
    }, 35_000);
    timers.push(hard);
    p.on("close", () => {
      for (const t of timers) clearTimeout(t);
      resolve(stdout);
    });
    p.on("error", (e) => {
      for (const t of timers) clearTimeout(t);
      reject(e);
    });

    timers.push(setTimeout(() => send(prompt + "\n"), 800));
    // /exit at ~8s: the mocked answer (4.5s delay) has normally landed; wait
    // for it as well so a slow tsx boot cannot cut the turn short.
    timers.push(
      setTimeout(() => {
        const until = Date.now() + 10_000;
        const tick = () => {
          if (stdout.includes("answer text") || Date.now() > until) {
            send("/exit\n");
            timers.push(setTimeout(() => p.stdin.end(), 1500));
          } else {
            timers.push(setTimeout(tick, 200));
          }
        };
        tick();
      }, 8000),
    );
  });
}

/** Count occurrences of `needle` across rows (a row may hold several). */
function count(rows: string[], needle: string): number {
  let n = 0;
  for (const r of rows) {
    let i = r.indexOf(needle);
    while (i >= 0) {
      n += 1;
      i = r.indexOf(needle, i + 1);
    }
  }
  return n;
}

describe("TTY painter end-to-end (ADR 0023)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-tty-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("full turn, no duplicated transcript across screen + scrollback", async () => {
    const stdout = await runFullTurn("hello marker ALPHA", dir, 80);

    // Raw byte-level: the stream painted the answer and the heartbeat, and the
    // live header carried an elapsed segment while the turn was running.
    expect(stdout).toContain("TANGO-42");
    expect(stdout).toContain("waiting · model");
    expect(stdout).toMatch(/·\s*\d+s/);

    // Replay every byte through the terminal emulator and inspect the screen.
    const term = new Term(24, 80);
    term.write(stdout);
    const snap = term.snapshot();

    // The core regression: scrolling up must never repeat old chat.
    expect(count(snap, "ALPHA")).toBe(1);
    expect(count(snap, "TANGO-42")).toBe(1);

    // Real API usage (prompt_tokens=42) is plumbed into the context display.
    expect(snap.filter((l) => /WITNESS/.test(l)).length).toBeGreaterThan(0);
    expect(snap.some((l) => /WITNESS/.test(l) && l.includes("42 / 1m"))).toBe(
      true,
    );

    // Footer + composer are on the live screen; the cursor sits on the input.
    const screen = term.screenRows();
    expect(screen.some((l) => l.includes("esc interrupt"))).toBe(true);
    expect(screen.some((l) => l.includes("›"))).toBe(true);
    expect(screen[term.cursor.row] ?? "").toContain("›");

    // Clean copy: nothing the painter emitted ends in whitespace.
    for (const l of term.paintedRows()) expect(l).toBe(l.trimEnd());
  }, 35_000);

  it("wrap-aware repaint keeps a wrapped prompt exactly once on a narrow terminal", async () => {
    // ~70 ASCII chars; the unique marker sits in the first wrap segment.
    const prompt =
      "mark-XYZ please wrap this long prompt across the narrow terminal cleanly";
    const stdout = await runFullTurn(prompt, dir, 40);

    const term = new Term(24, 40);
    term.write(stdout);
    const snap = term.snapshot();

    // The wrapped prompt and the answer each appear exactly once overall.
    expect(count(snap, "mark-XYZ")).toBe(1);
    expect(count(snap, "TANGO-42")).toBe(1);
  }, 35_000);

  it("bracketed paste sends multi-line clipboard block as ONE turn without steering or splitting", async () => {
    const pasted =
      "\x1b[200~PASTE-L1\n\nPASTE-L2\n/retry PASTE-L3\x1b[201~";
    const stdout = await runFullTurn(pasted, dir, 80);

    // Bracketed paste mode is enabled on TTY entry and disabled on exit.
    expect(stdout).toContain("\x1b[?2004h");
    expect(stdout).toContain("\x1b[?2004l");

    // Must NOT split into multiple turns or trigger mid-run steering / unknown slash cmd.
    expect(stdout).not.toContain("已注入矫正");
    expect(stdout).not.toContain("未知命令");

    const term = new Term(24, 80);
    term.write(stdout);
    const snap = term.snapshot();
    expect(count(snap, "PASTE-L1")).toBe(1);
    expect(count(snap, "PASTE-L3")).toBe(1);
    expect(count(snap, "TANGO-42")).toBe(1);
  }, 35_000);

  it("raw multi-line paste burst without bracketed markers still runs as ONE turn", async () => {
    const burst = "BURST-L1\nBURST-L2\nBURST-L3";
    const stdout = await runFullTurn(burst, dir, 80);

    expect(stdout).not.toContain("已注入矫正");
    const term = new Term(24, 80);
    term.write(stdout);
    const snap = term.snapshot();
    expect(count(snap, "BURST-L1")).toBe(1);
    expect(count(snap, "BURST-L3")).toBe(1);
    expect(count(snap, "TANGO-42")).toBe(1);
  }, 35_000);

  it("typing '/' shows completion popup and Tab completes command by leading letters", async () => {
    const stdout = await new Promise<string>((resolve, reject) => {
      const p = spawn(process.execPath, [tsxCli, cli], {
        cwd: dir,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          HARNESS_PROVIDER: "deepseek",
          HARNESS_API_KEY: "sk-mock",
          HARNESS_BASE_URL: BASE,
          HARNESS_MODEL: "deepseek-flash",
          HARNESS_SESSIONS_DIR: join(dir, ".harness", "sessions"),
          HARNESS_FOLD_REASONING: "off",
          NO_COLOR: "1",
          FORCE_COLOR: "0",
          DEEPSEEK_API_KEY: "",
          LONGCAT_API_KEY: "",
          DEEPSEEK_BASE_URL: BASE,
          LONGCAT_BASE_URL: BASE,
          HARNESS_HOME: join(dir, ".no-global-memory"),
          HARNESS_CWD: dir,
          HARNESS_TTY: "1",
          COLUMNS: "80",
        },
      });
      let out = "";
      let err = "";
      p.stdout!.on("data", (d: Buffer) => (out += d.toString()));
      p.stderr!.on("data", (d: Buffer) => (err += d.toString()));
      p.stdin.on("error", () => {});
      const send = (s: string) => {
        try {
          p.stdin.write(s);
        } catch {}
      };
      const hard = setTimeout(() => {
        p.kill();
        reject(new Error(`timeout; stderr:\n${err}`));
      }, 20_000);
      p.on("close", () => {
        clearTimeout(hard);
        resolve(out);
      });

      // Type `/u` -> popup appears, press Tab -> completes `/undo`, press Enter -> runs `/undo`.
      setTimeout(() => send("/u"), 800);
      setTimeout(() => send("\t"), 1100);
      setTimeout(() => send("\r"), 1300);
      // Type `/s`, press Down once to `/skill`? Test `/st` + Tab + Enter -> `/status`, then `/exit`.
      setTimeout(() => send("/st"), 1700);
      setTimeout(() => send("\t"), 1900);
      setTimeout(() => send("\r"), 2100);
      setTimeout(() => send("/exit\n"), 2500);
    });

    const term = new Term(24, 80);
    term.write(stdout);
    const all = term.snapshot().join("\n");
    expect(stdout).toContain("tab 补全");
    expect(all).toContain("没有可回滚的检查点");
    expect(all).toContain("deepseek/deepseek-flash");
    expect(all).not.toContain("未知命令");
  }, 25_000);
});
