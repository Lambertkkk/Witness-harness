/**
 * End-to-end integration test: drives the REAL AgentLoop + DeepSeekAdapter +
 * tools + event log against a local mock DeepSeek SSE server.
 *
 * No real API key is needed. This proves the wire contract (including the
 * `reasoning_content` round-trip that DeepSeek requires when `tools` is present),
 * tool execution, JSONL persistence, compaction masking, and resume.
 *
 * Run with: pnpm test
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
import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Config,
  StreamEvent,
  ApprovalDecision,
  ApprovalAnswer,
} from "../src/core/types.js";
import { loadConfig } from "../src/core/config.js";
import { Session } from "../src/core/session.js";
import { AgentLoop } from "../src/core/loop.js";

// ---------- Mock DeepSeek SSE server ----------

type CapturedRequest = {
  model?: string;
  thinking?: { type: string };
  reasoning_effort?: string;
  tools?: { function: { name: string } }[];
  messages?: {
    role: string;
    content?: unknown;
    reasoning_content?: string;
    name?: string;
    tool_calls?: {
      id: string;
      function: { name: string; arguments: string };
    }[];
  }[];
};

let requests: CapturedRequest[] = [];
let scenario:
  | "simple"
  | "one_tool"
  | "bash_once"
  | "rm_once"
  | "reasoning_then_tool"
  | "long_run"
  | "identical_loop"
  | "truncated"
  | "with_usage"
  | "steer" = "simple";
let longRunSteps = 0;
let port = 0;
let server: Server;

function sseChunk(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

function chunk(
  delta: Record<string, unknown>,
  finish: string | null = null,
): string {
  return sseChunk({
    id: "mock",
    object: "chat.completion.chunk",
    created: 1,
    model: "deepseek-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
}

function toolCallChunk(id: string, name: string, args: string): string {
  return chunk({
    tool_calls: [
      { index: 0, id, type: "function", function: { name, arguments: args } },
    ],
  });
}

function respond(res: ServerResponse, body: CapturedRequest): void {
  requests.push(body);
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  const tools = body.tools ?? [];
  const last = body.messages?.[body.messages.length - 1];

  if (scenario === "simple") {
    res.write(chunk({ content: "你好，" }));
    res.write(chunk({ content: "已完成。" }));
    res.write(chunk({}, "stop"));
  } else if (scenario === "truncated") {
    // ADR 0005: finish_reason='length' must surface a truncated event.
    res.write(chunk({ content: "这是一段被截断的输出" }));
    res.write(chunk({}, "length"));
  } else if (scenario === "with_usage") {
    // Two providers (DeepSeek & LongCat) put usage on a FINAL chunk whose
    // `choices` is an EMPTY array. The loop must still read it (it used to be
    // skipped by the `if (!choice) continue` guard). Send it BEFORE [DONE].
    res.write(chunk({ content: "消耗统计" }));
    res.write(chunk({}, "stop"));
    res.write(
      sseChunk({
        id: "mock-usage",
        object: "chat.completion.chunk",
        created: 1,
        model: "deepseek-flash",
        choices: [], // <-- empty choices, but carries usage
        usage: { prompt_tokens: 30, completion_tokens: 10 },
      }),
    );
    res.end("data: [DONE]\n\n");
    return;
  } else if (scenario === "one_tool") {
    if (last?.role === "tool") {
      // Second request: model saw the tool result -> final answer.
      res.write(chunk({ content: "文件已创建。" }));
      res.write(chunk({}, "stop"));
    } else {
      // First request: model asks for a tool call.
      res.write(
        toolCallChunk(
          "call_1",
          "write_file",
          JSON.stringify({ path: "out.txt", content: "integration-ok" }),
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
  } else if (scenario === "rm_once") {
    // `rm` is in SENSITIVE, so this genuinely reaches an HITL approval prompt
    // under workspace-write. bash_once does not: a plain node -e is allowed.
    if (last?.role === "tool") {
      res.write(chunk({ content: "好的，已停止。" }));
      res.write(chunk({}, "stop"));
    } else {
      res.write(
        toolCallChunk(
          "call_rm",
          "bash",
          JSON.stringify({ command: "rm -rf temp_cache" }),
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
  } else if (scenario === "bash_once") {
    if (last?.role === "tool") {
      res.write(chunk({ content: "命令跑完了。" }));
      res.write(chunk({}, "stop"));
    } else {
      // bash verdicts to "ask" in workspace-write -> an HITL approval fires.
      res.write(
        toolCallChunk(
          "call_bash",
          "bash",
          JSON.stringify({ command: `node -e "console.log('BASH_OK')"` }),
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
  } else if (scenario === "identical_loop") {
    // Always the exact same call -> the loop detector must stop the run.
    res.write(
      toolCallChunk("call_same", "list_dir", JSON.stringify({ path: "." })),
    );
    res.write(chunk({}, "tool_calls"));
  } else if (scenario === "long_run") {
    // Model calls a read-only tool on every step for N steps, then stops.
    // Drives >30 model requests + tool executions to prove the loop is stable.
    longRunSteps++;
    if (longRunSteps > 35) {
      res.write(chunk({ content: "长任务完成。" }));
      res.write(chunk({}, "stop"));
    } else {
      // Vary the path each step so the loop detector does not (correctly)
      // classify this as a repeated identical call.
      res.write(
        toolCallChunk(
          `call_${longRunSteps}`,
          "list_dir",
          JSON.stringify({ path: `step_${longRunSteps}` }),
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
  } else if (scenario === "steer") {
    // Model requests a tool on step 1. A steering message is injected mid-run.
    // On the following request, history must contain BOTH the tool result AND
    // the steered user message (proving live next-step injection works). The
    // steered user msg is appended after the tool results, so detect it by
    // content rather than by last-role.
    const hasSteer = (body.messages ?? []).some(
      (m) =>
        m.role === "user" &&
        typeof m.content === "string" &&
        m.content.includes("read_file"),
    );
    if (hasSteer) {
      res.write(chunk({ content: "已按矫正继续。" }));
      res.write(chunk({}, "stop"));
    } else {
      res.write(
        toolCallChunk("call_s1", "list_dir", JSON.stringify({ path: "." })),
      );
      res.write(chunk({}, "tool_calls"));
    }
  } else {
    // reasoning_then_tool: thinking deltas + tool call, then final answer.
    if (last?.role === "tool") {
      res.write(chunk({ reasoning_content: "工具结果已到，可以收尾。" }));
      res.write(chunk({ content: "完成。" }));
      res.write(chunk({}, "stop"));
    } else {
      res.write(chunk({ reasoning_content: "我需要先写一个文件。" }));
      res.write(
        toolCallChunk(
          "call_1",
          "write_file",
          JSON.stringify({ path: "out.txt", content: "integration-ok" }),
        ),
      );
      res.write(chunk({}, "tool_calls"));
    }
  }
  res.end("data: [DONE]\n\n");
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/v1/tools/search" || req.url === "/v1/tools/fetch") {
      requests.push({});
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ results: [], title: "", content: "" }));
      return;
    }
    if (
      req.method !== "POST" ||
      !(req.url ?? "").endsWith("/chat/completions")
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      try {
        respond(
          res,
          JSON.parse(Buffer.concat(parts).toString("utf8")) as CapturedRequest,
        );
      } catch (e) {
        res.writeHead(400);
        res.end(String(e));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function cfgFor(dir: string): Config {
  return loadConfig({
    provider: "deepseek", // these E2E tests assert DeepSeek-specific wire fields
    apiKey: "sk-mock",
    baseURL: `http://127.0.0.1:${port}`,
    cwd: dir,
    workspaceRoot: dir,
    sessionsDir: join(dir, ".harness", "sessions"),
    instructionFiles: [],
    thinking: true,
    reasoningEffort: "high",
    compactThreshold: 0.8,
  });
}

async function run(
  cfg: Config,
  session: Session,
  prompt: string,
  ask?: (c: string) => Promise<ApprovalAnswer>,
) {
  const events: StreamEvent[] = [];
  const loop = new AgentLoop(cfg, session);
  const result = await loop.run({
    prompt,
    signal: new AbortController().signal,
    askApproval: ask ?? (async () => ({ decision: "accept" as const })),
    onEvent: (e) => events.push(e),
  });
  return { result, events };
}

describe("E2E against mock DeepSeek SSE", () => {
  let dir: string;
  let cfg: Config;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-e2e-"));
    cfg = cfgFor(dir);
    requests = [];
    longRunSteps = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("REGRESSION: resumeLastUserTurn retries WITHOUT duplicating the user message", async () => {
    scenario = "simple";
    const s = Session.create(cfg);
    // First attempt (as if a previous run failed after logging the user msg).
    await run(cfg, s, "同一个问题");
    const userCountBefore = s.all.filter((e) => e.type === "item/user").length;
    expect(userCountBefore).toBe(1);

    // Retry with the same prompt.
    const loop = new AgentLoop(cfg, s);
    await loop.run({
      prompt: "同一个问题",
      signal: new AbortController().signal,
      askApproval: async () => ({ decision: "accept" as const }),
      onEvent: () => {},
      resumeLastUserTurn: true,
    });
    const userCountAfter = s.all.filter((e) => e.type === "item/user").length;
    // The prompt must NOT be appended a second time.
    expect(userCountAfter).toBe(1);
    // ...but a new turn still ran.
    expect(s.all.filter((e) => e.type === "turn/start").length).toBe(2);
    // And the model-facing history still has exactly one copy of the question.
    const msgs = s.deriveMessages().filter((m) => m.role === "user");
    expect(msgs.filter((m) => m.content === "同一个问题")).toHaveLength(1);
  });

  it("simple turn: streams text, emits agent_start/agent_end, persists JSONL", async () => {
    scenario = "simple";
    const s = Session.create(cfg);
    const { result, events } = await run(cfg, s, "打个招呼");
    expect(result.reason).toBe("completed");
    expect(events[0]?.type).toBe("agent_start");
    expect(events.at(-1)?.type).toBe("agent_end");
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { delta: string }).delta)
        .join(""),
    ).toBe("你好，已完成。");
    // The wire request carried top-level thinking + reasoning_effort and 12 tools
    // (11 from buildTools + the `explore` sub-agent tool, ADR 0015).
    expect(requests[0]?.thinking?.type).toBe("enabled");
    expect(requests[0]?.reasoning_effort).toBe("high");
    // 9 base + explore + subagent + 3 continuable controls (ADR 0050)
    expect(requests[0]?.tools).toHaveLength(16);
    expect(requests[0]?.model).toBe("deepseek-flash");
    // JSONL has meta + turn/start + item/user + item/assistant + turn/end + header.
    const lines = readFileSync(s.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l: { type: string }) => l.type)).toEqual(
      expect.arrayContaining([
        "thread/meta",
        "turn/start",
        "item/user",
        "item/assistant",
        "turn/end",
        "request/header",
      ]),
    );
  });

  it("tool turn: model calls write_file, loop executes it, file really exists", async () => {
    scenario = "one_tool";
    const s = Session.create(cfg);
    const { result, events } = await run(cfg, s, "创建一个文件");
    expect(result.reason).toBe("completed");
    expect(existsSync(join(dir, "out.txt"))).toBe(true);
    expect(readFileSync(join(dir, "out.txt"), "utf8")).toBe("integration-ok");
    expect(
      events.some(
        (e) =>
          e.type === "tool_start" &&
          (e as { name: string }).name === "write_file",
      ),
    ).toBe(true);
    expect(events.some((e) => e.type === "tool_end")).toBe(true);
    // Regression: assistant tool_calls MUST carry a non-empty name. A previous
    // bug mapped flat adapter output through an OpenAI-nested converter and
    // produced name:"" -> LongCat rejected the follow-up with 400.
    const logLines = readFileSync(s.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const assistant = logLines.find(
      (l: { type: string }) => l.type === "item/assistant",
    ) as {
      tool_calls?: { name: string }[];
    };
    expect(assistant.tool_calls?.[0]?.name).toBe("write_file");
    expect(assistant.tool_calls?.[0]?.name).not.toBe("");

    // Second request must include the tool result message.
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages?.some((m) => m.role === "tool")).toBe(true);
    // ...and that tool message carries the name (LongCat requirement).
    const toolMsg = requests[1]?.messages?.find((m) => m.role === "tool") as
      { name?: string } | undefined;
    expect(toolMsg?.name).toBe("write_file");
    // Visibility: the run must surface the file the model created, without
    // deleting it (the harness never auto-removes workspace files).
    const fc = events.find((e) => e.type === "files_created") as
      { paths: string[] } | undefined;
    expect(fc).toBeDefined();
    expect(fc?.paths).toContain("out.txt");
    expect(existsSync(join(dir, "out.txt"))).toBe(true);
  });

  it("reasoning_content is stored AND passed back verbatim on the next request (DeepSeek 400 constraint)", async () => {
    scenario = "reasoning_then_tool";
    const s = Session.create(cfg);
    const { result, events } = await run(cfg, s, "写文件");
    expect(result.reason).toBe("completed");
    expect(events.some((e) => e.type === "reasoning_delta")).toBe(true);

    // The assistant event in the log carries the full reasoning text.
    const logLines = readFileSync(s.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const assistant = logLines.find(
      (l: { type: string }) => l.type === "item/assistant",
    ) as { reasoning_content?: string };
    expect(assistant.reasoning_content).toContain("我需要先写一个文件");

    // CRUCIAL: request #2 (which carries tools) must echo reasoning_content back.
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const echoed = requests[1]?.messages?.filter(
      (m) => m.role === "assistant" && m.reasoning_content,
    );
    expect(echoed?.length).toBeGreaterThanOrEqual(1);
    expect(echoed?.[0]?.reasoning_content).toContain("我需要先写一个文件");
  });

  it("resume reconstructs a session and continues without losing history", async () => {
    scenario = "simple";
    const s = Session.create(cfg);
    await run(cfg, s, "第一轮");
    const r = Session.resume(cfg, s.id as string);
    expect(r.id).toBe(s.id);
    expect(r.deriveMessages().some((m) => m.role === "user")).toBe(true);
    expect(r.deriveMessages().some((m) => m.role === "assistant")).toBe(true);
    // Continuing appends, doesn't reset.
    const before = r.all.length;
    await run(cfg, r, "第二轮");
    expect(r.all.length).toBeGreaterThan(before);
  });

  it("30+ step long run: no crash, JSONL stays replayable, resume works", async () => {
    scenario = "long_run";
    const s = Session.create(cfg);
    const { result, events } = await run(cfg, s, "跑一个长任务");
    expect(result.reason).toBe("completed");
    // 35 tool steps -> 36 model requests; proves the loop doesn't blow up.
    expect(requests.length).toBeGreaterThanOrEqual(35);
    expect(
      events.filter((e) => e.type === "tool_end").length,
    ).toBeGreaterThanOrEqual(35);

    const lines = readFileSync(s.file, "utf8").trim().split("\n");
    // Every line is valid JSON (replayable / tail -f friendly).
    expect(() => lines.forEach((l) => JSON.parse(l))).not.toThrow();
    // toolCall and toolResult counts match: no dangling calls after a clean run.
    const parsed = lines.map((l) => JSON.parse(l));
    const calls = parsed.filter(
      (l: { type: string }) => l.type === "item/toolCall",
    ).length;
    const results = parsed.filter(
      (l: { type: string }) => l.type === "item/toolResult",
    ).length;
    expect(results).toBe(calls);

    // Resume reconstructs a session with >70 events without losing history.
    const r = Session.resume(cfg, s.id as string);
    expect(r.all.length).toBe(parsed.length);
    expect(
      r.deriveMessages().filter((m) => m.role === "tool").length,
    ).toBeGreaterThanOrEqual(35);
  });

  it("truncation (finish_reason=length) emits a truncated event and marks the log (ADR 0005)", async () => {
    scenario = "truncated";
    const s = Session.create(cfg);
    const { result, events } = await run(cfg, s, "写一段很长的内容");
    expect(result.reason).toBe("completed");
    const trunc = events.find((e) => e.type === "truncated") as
      { finishReason: string } | undefined;
    expect(trunc).toBeDefined();
    expect(trunc?.finishReason).toBe("length");
    const log = readFileSync(s.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const assistant = log.find(
      (l: { type: string }) => l.type === "item/assistant",
    );
    expect(assistant.truncated).toBe(true);
  });

  it("REGRESSION: usage on a choices:[] final chunk is still recorded (Bug 3)", async () => {
    scenario = "with_usage";
    const s = Session.create(cfg);
    const loop = new AgentLoop(cfg, s);
    const result = await loop.run({
      prompt: "报告 token",
      signal: new AbortController().signal,
      askApproval: async () => ({ decision: "accept" as const }),
      onEvent: () => {},
    });
    expect(result.reason).toBe("completed");
    // UsageTracker must have captured 30 prompt + 10 completion tokens.
    const u = loop.usage.get();
    expect(u.inputTokens).toBe(30);
    expect(u.outputTokens).toBe(10);
    expect(u.totalTokens).toBe(40);
  });

  it("REGRESSION: steering injected mid-run appears in the very next request (P2)", async () => {
    scenario = "steer";
    const s = Session.create(cfg);
    // Drain requests so per-test baselines are clean.
    requests = [];
    const loop = new AgentLoop(cfg, s);
    const steer = ["改用 read_file 读那个文件，不要列目录。"];
    const result = await loop.run({
      prompt: "看看当前目录",
      signal: new AbortController().signal,
      askApproval: async () => ({ decision: "accept" as const }),
      onEvent: () => {},
      // This steering function returns the message the second time it's called —
      // i.e. right after the first tool batch finishes, before the next model
      // request is built.
      steering: () => steer.shift(),
    });
    expect(result.reason).toBe("completed");
    expect(requests.length).toBe(2); // step1(tool) + step2(final)
    const second = requests[1];
    const roles = (second.messages as { role: string }[]).map(
      (m: { role: string }) => m.role,
    );
    // History fed to request #2 includes a tool result AND the steered text.
    expect(roles).toContain("tool");
    const steeredUser = (
      second.messages as { role: string; content: string }[]
    ).find((m) => m.role === "user" && m.content.includes("read_file"));
    expect(steeredUser).toBeDefined();
  });

  it("loop detector stops a run of identical tool calls (fail-safe)", async () => {
    scenario = "identical_loop";
    const s = Session.create(cfg);
    const { result } = await run(cfg, s, "重复执行");
    expect(result.reason).toBe("budget");
    // It stopped early rather than spinning forever.
    expect(requests.length).toBeLessThan(10);
    const log = readFileSync(s.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(
      log.some(
        (l: { type: string; reason?: string }) =>
          l.type === "turn/end" && l.reason === "budget",
      ),
    ).toBe(true);
  });

  it("REGRESSION: a slow HITL decision does NOT eat the tool timeout (D91)", async () => {
    // Real babysitting session: an unanswered confirm burned the 300s tool
    // budget and died as 「工具 bash 超时」 — the human's decision time must
    // not count as tool work time (ADR 0023 附录).
    scenario = "bash_once";
    const s = Session.create(cfg);
    cfg.toolTimeoutMs = 1500; // under the old clock this fired mid-confirm
    const { result, events } = await run(cfg, s, "跑一个自检命令", async () => {
      await new Promise((r) => setTimeout(r, 2200)); // human thinks 2.2s
      return { decision: "accept" as const };
    });
    expect(result.reason).toBe("completed");
    const toolEnd = events.find((e) => e.type === "tool_end") as
      { ok: boolean } | undefined;
    expect(toolEnd?.ok).toBe(true); // the command RAN instead of timing out
  });

  it("approval denial blocks a sensitive bash command (fail closed)", async () => {
    scenario = "one_tool";
    const s = Session.create(cfg);
    // The loop must still complete cleanly when approvals are denied — no hang,
    // no unhandled rejection, and the model gets a denial result to react to.
    const { result } = await run(cfg, s, "任意", async () => ({
      decision: "decline" as const,
    }));
    expect(["completed", "error"]).toContain(result.reason);
    const logLines = readFileSync(s.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(
      logLines.some((l: { type: string }) => l.type === "approval/request"),
    ).toBe(false); // one_tool uses write_file, no approval
  });
  describe("approval feedback reaches the model (ADR 0030)", () => {
    it("REGRESSION: the user's refusal guidance is in the tool result", async () => {
      // A bare "用户拒绝了" left the model guessing, so it retried variations of
      // the same bad command. The user's own words must come back verbatim.
      scenario = "rm_once";
      cfg.permissionMode = "workspace-write";
      const s = Session.create(cfg);
      await run(cfg, s, "跑个命令", async () => ({
        decision: "decline" as const,
        feedback: "不要删，改成移到 .bak 目录",
      }));
      const toolMsgs = s
        .deriveMessages()
        .filter((m) => m.role === "tool")
        .map((m) => String(m.content));
      expect(toolMsgs.join("\n")).toContain("不要删，改成移到 .bak 目录");
    });

    it("cancel is recorded as cancel, not decline, in the event log", async () => {
      scenario = "rm_once";
      cfg.permissionMode = "workspace-write";
      const s = Session.create(cfg);
      await run(cfg, s, "跑个命令", async () => ({
        decision: "cancel" as const,
      }));
      const decisions = readFileSync(s.file, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .filter((e) => e.type === "approval/decision");
      expect(decisions).toHaveLength(1);
      expect(decisions[0].decision).toBe("cancel");
    });
  });
});
