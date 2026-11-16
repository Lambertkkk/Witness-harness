// Hands-off driver for a witness run (ADR 0023 follow-up babysitting):
// spawns the interactive CLI with pipes, so THIS script owns stdin and can
// answer every HITL confirmation instantly. An unanswered confirm used to eat
// the 300s tool timeout and stall long tasks forever.
// Usage: node scripts/drive-run.mjs <cwd> <prompt>
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const cwd = process.argv[2];
const prompt = process.argv[3];
if (!cwd || !prompt) {
  console.error("usage: node scripts/drive-run.mjs <cwd> <prompt>");
  process.exit(2);
}

const repo = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const logFile = join(process.env.TEMP ?? ".", "drive-run-raw.log");
mkdirSync(cwd, { recursive: true });

const child = spawn(
  process.execPath,
  [join(repo, "node_modules", "tsx", "dist", "cli.mjs"), join(repo, "src", "cli.ts"), "--cwd", cwd],
  {
    cwd,
    env: {
      ...process.env,
      HARNESS_SESSIONS_DIR: join(process.env.TEMP ?? ".", "drive-run-sessions"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  },
);

const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
let raw = "";
let pendingApproval = false;
let lastOutputAt = Date.now();
let startedAt = Date.now();
let answered = 0;
const DANGEROUS = /rm -rf|rm -r |del \/|Remove-Item|format |mkfs|reg add|shutdown|taskkill|rd \/s|icacls|cipher \//i;

const onText = (d) => {
  const s = d.toString();
  raw += s;
  writeFileSync(logFile, raw);
  lastOutputAt = Date.now();
  const t = strip(s);
  const askIdx = Math.max(t.indexOf("[y允许"), t.indexOf("y 允许"), t.indexOf("allow execution"));
  if (askIdx >= 0) {
    pendingApproval = true;
    const reason = t.slice(askIdx, askIdx + 160).replace(/\s+/g, " ");
    if (DANGEROUS.test(reason)) {
      console.log("NEEDS_HUMAN dangerous approval:", reason);
      process.exit(99);
    }
    child.stdin.write("y\n");
    answered++;
    pendingApproval = false;
    console.log(`approved #${answered}: ${reason.slice(0, 100)}`);
  }
};
child.stdout.on("data", onText);
child.stderr.on("data", onText);

// Send the task.
setTimeout(() => {
  child.stdin.write(prompt + "\n");
  console.log("prompt sent:", prompt.slice(0, 60) + "…");
}, 2500);

// The spin repaints every 90ms while a run is active, so a quiet stream means
// either "waiting for input at the composer" (run finished) or a hung child.
const ticker = setInterval(() => {
  const quiet = Date.now() - lastOutputAt;
  const mins = Math.round((Date.now() - startedAt) / 60000);
  if (quiet > 20000 && !pendingApproval) {
    child.stdin.write("/exit\n");
    console.log(`quiet ${Math.round(quiet / 1000)}s → sending /exit (run presumed finished)`);
    setTimeout(() => child.kill(), 4000);
    return;
  }
  if (Date.now() - startedAt > 40 * 60_000) {
    console.log("TIMEOUT 40min → killing");
    child.kill();
    return;
  }
  console.log(`… alive ${mins}m, out ${(raw.length / 1024) | 0}KB, approvals ${answered}, quiet ${Math.round(quiet / 1000)}s`);
}, 60_000);
ticker.unref();

child.on("close", (code) => {
  clearInterval(ticker);
  writeFileSync(logFile, raw);
  console.log(`child exited code=${code}, approvals answered=${answered}, raw log: ${logFile}`);
  process.exit(0);
});
