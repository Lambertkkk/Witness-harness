/**
 * Minimal eval harness: run real prompts against the real server
 * (in-process AcpAdapter, same path the desktop uses) in throwaway
 * workspaces, then verify with a shell command. Prints success,
 * steps, tokens and cache-hit rate per case — the numbers every
 * prompt/tool/effort change should be judged by.
 *
 * Usage: pnpm tsx scripts/eval.ts [--filter <substr>] [--keep]
 * Requires a configured provider key (.env in repo root), like the CLI.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/core/config.js";
import { AcpAdapter } from "../src/server/acp-adapter.js";
import { JsonLineWriter, type RpcMessage } from "../src/server/protocol.js";

interface EvalCase {
  name: string;
  files?: Record<string, string>;
  prompt: string;
  verify: string;
  timeoutMs?: number;
}

const args = process.argv.slice(2);
const filterIdx = args.indexOf("--filter");
const filter = filterIdx >= 0 ? args[filterIdx + 1] : undefined;
const keep = args.includes("--keep");

const casesPath = join(process.cwd(), "evals", "cases.json");
const cases = JSON.parse(readFileSync(casesPath, "utf8")) as EvalCase[];
const selected = filter ? cases.filter((c) => c.name.includes(filter)) : cases;
if (!selected.length) {
  console.error(`no cases matched${filter ? ` filter "${filter}"` : ""}`);
  process.exit(2);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runCase(c: EvalCase): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), "witness-eval-"));
  const started = Date.now();
  let tokensIn = 0;
  let tokensOut = 0;
  let tokensCached = 0;
  let toolCalls = 0;
  let approvals = 0;
  let failure = "";
  const outbound: RpcMessage[] = [];
  try {
    for (const [rel, content] of Object.entries(c.files ?? {})) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    const writer = new JsonLineWriter((line) => outbound.push(JSON.parse(line) as RpcMessage));
    const adapter = new AcpAdapter(writer, {
      cwd: dir,
      workspaceRoot: dir,
      sessionsDir: join(dir, ".harness", "sessions"),
      instructionFiles: [],
      permissionMode: "danger-full-access",
    });
    await adapter.handle({ id: 1, method: "initialize", params: {} });
    // Default: WorkBuddy gateway deepseek-v4.1-flash, reusing the
    // local WorkBuddy login exactly like the desktop (server resolves
    // the token from the plugin auth file; nothing to paste here).
    // Override with EVAL_PROVIDER/EVAL_MODEL/EVAL_BASE_URL/EVAL_API_KEY.
    const selection = {
      cwd: dir,
      provider: process.env.EVAL_PROVIDER ?? "workbuddy",
      model: process.env.EVAL_MODEL ?? "deepseek-v4.1-flash",
      baseURL: process.env.EVAL_BASE_URL ?? "https://copilot.tencent.com/v2",
      ...(process.env.EVAL_API_KEY ? { apiKey: process.env.EVAL_API_KEY } : {}),
    };
    await adapter.handle({ id: 2, method: "session/new", params: selection });
    const newRes = outbound.find((m) => "id" in m && m.id === 2) as
      | { result?: { sessionId?: string } }
      | undefined;
    const sessionId = newRes?.result?.sessionId;
    if (!sessionId) throw new Error("session/new failed");
    await adapter.handle({
      id: 3,
      method: "session/prompt",
      params: { sessionId, text: c.prompt },
    });
    const timeoutMs = c.timeoutMs ?? 600_000;
    let ended = false;
    let handledApprovals = 0;
    while (Date.now() - started < timeoutMs) {
      // Auto-accept any approval requests (eval is unattended; the
      // security gates themselves are covered by unit tests).
      const requests = outbound.filter(
        (m) => "method" in m && m.method === "session/request_permission",
      ) as { id: string | number }[];
      while (handledApprovals < requests.length) {
        const req = requests[handledApprovals++];
        approvals++;
        await adapter.handle({ id: req!.id, result: { decision: "accept" } });
      }
      for (const m of outbound) {
        if (!("method" in m) || m.method !== "session/update") continue;
        const update = (m.params as { update?: Record<string, unknown> } | undefined)?.update;
        if (!update) continue;
        if (update.type === "usage") {
          tokensIn += Number(update.inputTokens ?? 0);
          tokensOut += Number(update.outputTokens ?? 0);
          tokensCached += Number(update.cachedTokens ?? 0);
        } else if (update.type === "tool_start") {
          toolCalls++;
        } else if (update.type === "agent_end" || update.type === "turn_end") {
          if (update.type === "agent_end") ended = true;
        }
      }
      if (ended) break;
      await sleep(250);
    }
    if (!ended) throw new Error(`timeout after ${timeoutMs}ms without agent_end`);
    // Verify with a shell command in the case workspace.
    try {
      execFileSync(c.verify, { cwd: dir, shell: true, timeout: 120_000, stdio: "pipe" });
    } catch (e) {
      const err = e as { stdout?: Buffer; stderr?: Buffer; message?: string };
      const detail = `${err.stdout?.toString() ?? ""}${err.stderr?.toString() ?? ""}`.trim().slice(0, 400);
      throw new Error(`verify failed: ${detail || err.message || "exit != 0"}`);
    }
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
    // Surface the tail of the notification stream for diagnosis.
    try {
      const tail = outbound.slice(-6).map((m) => JSON.stringify(m).slice(0, 240));
      if (tail.length) failure += `\n     tail: ${tail.join(" | ")}`;
    } catch {
      /* outbound may be undeclared on early failure */
    }
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const cacheRate = tokensIn > 0 ? Math.round((tokensCached / tokensIn) * 100) : 0;
  const pass = !failure;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${c.name}  ${secs}s  steps=${toolCalls}  tokens=${tokensIn}+${tokensOut}  cache=${cacheRate}% (${tokensCached})  approvals=${approvals}${keep ? `  dir=${dir}` : ""}`,
  );
  if (!pass) console.log(`     ${failure}`);
  return pass;
}

let passed = 0;
for (const c of selected) {
  if (await runCase(c)) passed++;
}
console.log(`\n${passed}/${selected.length} passed`);
process.exit(passed === selected.length ? 0 : 1);
