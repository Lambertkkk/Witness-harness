import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/core/config.js";
import {
  DeepSeekAdapter,
  type LLMChunk,
  type LLMDone,
} from "../src/llm/deepseek.js";
import { Session } from "../src/core/session.js";
import { AgentLoop } from "../src/core/loop.js";
import {
  SubagentRegistry,
  runSubagentRun,
  type SubagentRunParams,
  type SubagentRunResult,
} from "../src/core/subagent.js";
import {
  buildSubagentTool,
  buildSubagentControlTools,
  buildExploreSubagentTool,
} from "../src/tools/subagent.js";
import { makeToolContext } from "../src/tools/helpers.js";
import type { Config } from "../src/core/types.js";

type Script =
  | { text: string }
  | { toolCalls: { id: string; name: string; arguments: string }[] };

/** Scripted adapter: each stream() call consumes the next script. */
class StubAdapter extends DeepSeekAdapter {
  calls = 0;
  constructor(
    cfg: Config,
    private scripts: Script[],
  ) {
    super(cfg);
  }
  override async *stream(): AsyncGenerator<LLMChunk, LLMDone, void> {
    this.calls++;
    const script = this.scripts.shift() ?? { text: "(no script)" };
    if ("toolCalls" in script) {
      yield { type: "tool_calls", calls: script.toolCalls };
      return {
        content: null,
        reasoningContent: undefined,
        toolCalls: script.toolCalls,
        finishReason: "tool_calls",
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      };
    }
    yield { type: "text", delta: script.text };
    return {
      content: script.text,
      reasoningContent: undefined,
      toolCalls: [],
      finishReason: "stop",
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    };
  }
}

function makeCfg(dir: string): Config {
  return loadConfig({
    apiKey: "sk-test",
    cwd: dir,
    workspaceRoot: dir,
    sessionsDir: join(dir, ".harness", "sessions"),
    instructionFiles: [],
  });
}

const acceptAll = async () => ({ decision: "accept" as const });

describe("General subagent delegation (ADR 0050, DSH-style)", () => {
  let dir: string;
  let cfg: Config;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-subg-"));
    cfg = makeCfg(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("spawn: child works in its own session, parent sees only the final text", async () => {
    writeFileSync(join(dir, "a.txt"), "hello-sub");
    const parent = Session.create(cfg);
    const stub = new StubAdapter(cfg, [
      {
        toolCalls: [
          {
            id: "c1",
            name: "read_file",
            arguments: JSON.stringify({ path: "a.txt" }),
          },
        ],
      },
      { text: "文件内容是 hello-sub" },
    ]);
    const result = await runSubagentRun({
      cfg,
      parentSession: parent,
      description: "读文件",
      prompt: "读 a.txt 并回答其内容",
      mode: "spawn",
      signal: new AbortController().signal,
      host: { adapter: stub },
      depth: 0,
    });
    expect(result.reason).toBe("completed");
    expect(result.finalText).toContain("hello-sub");
    expect(result.sessionId).not.toBe(parent.id);
    // Parent transcript untouched by the child's work.
    expect(parent.deriveMessages()).toHaveLength(0);
    // Child session holds its own tool exchange.
    const childRoles = result.child.deriveMessages().map((m) => m.role);
    expect(childRoles).toContain("tool");
  });

  it("fork: seeds completed turns only, never the in-flight turn", async () => {
    const parent = Session.create(cfg);
    const t1 = parent.newTurnId();
    parent.append({
      type: "item/user",
      turnId: t1,
      content: "第一轮的问题",
    } as never);
    parent.append({
      type: "item/assistant",
      turnId: t1,
      content: "第一轮的回答",
      tool_calls: [{ id: "call_1", name: "read_file", arguments: "{}" }],
    } as never);
    parent.append({
      type: "item/toolResult",
      turnId: t1,
      callId: parent.asCallId("call_1"),
      ok: true,
      content: "工具结果",
    } as never);
    parent.append({
      type: "turn/end",
      turnId: t1,
      reason: "completed",
    } as never);
    // In-flight turn: must NOT leak into the fork.
    const t2 = parent.newTurnId();
    parent.append({
      type: "item/user",
      turnId: t2,
      content: "正在进行轮次的问题",
    } as never);

    const completed = parent.completedMessages();
    expect(completed.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);

    const stub = new StubAdapter(cfg, [{ text: "基于历史的回答" }]);
    const result = await runSubagentRun({
      cfg,
      parentSession: parent,
      description: "跟进分析",
      prompt: "基于前面的内容给出结论",
      mode: "fork",
      signal: new AbortController().signal,
      host: { adapter: stub },
      depth: 0,
    });
    expect(result.finalText).toBe("基于历史的回答");
    const childTexts = result.child
      .deriveMessages()
      .map((m) =>
        typeof m.content === "string" ? m.content : JSON.stringify(m.content),
      );
    expect(childTexts.some((t) => t.includes("第一轮的问题"))).toBe(true);
    expect(childTexts.some((t) => t.includes("正在进行轮次的问题"))).toBe(
      false,
    );
  });

  it("depth cap: subagent and explore refuse to delegate past the limit", async () => {
    const parent = Session.create(cfg);
    const stub = new StubAdapter(cfg, [{ text: "不应被调用" }]);
    const host = { adapter: stub, depth: 1, maxDepth: 1 };
    const ctx = makeToolContext(cfg, new AbortController().signal, acceptAll);
    const sub = buildSubagentTool(cfg, parent, host);
    const r1 = await sub.execute(
      { description: "x", prompt: "y".repeat(10) },
      ctx,
    );
    expect(r1.isError).toBe(true);
    expect(r1.content).toContain("深度上限");
    const exp = buildExploreSubagentTool(cfg, parent, host);
    const r2 = await exp.execute({ objective: "调查一个问题目标" }, ctx);
    expect(r2.isError).toBe(true);
    expect(stub.calls).toBe(0);
  });

  it("parent loop can call subagent end-to-end (adapter inherited)", async () => {
    const parent = Session.create(cfg);
    const stub = new StubAdapter(cfg, [
      {
        toolCalls: [
          {
            id: "p1",
            name: "subagent",
            arguments: JSON.stringify({
              description: "读文件",
              prompt: "读 a.txt 并回答内容",
            }),
          },
        ],
      },
      { text: "子回复：文件内容是 hello-sub" },
      { text: "已收到子报告，任务完成" },
    ]);
    const loop = new AgentLoop(cfg, parent, [], [], { adapter: stub });
    expect(loop.tools.map((t) => t.name)).toContain("subagent");
    expect(loop.tools.map((t) => t.name)).toContain("send_message");
    const result = await loop.run({
      prompt: "派子agent读文件",
      signal: new AbortController().signal,
      askApproval: acceptAll,
    });
    expect(result.reason).toBe("completed");
    const msgs = parent.deriveMessages();
    const toolMsg = msgs.find((m) => m.role === "tool");
    expect(toolMsg).toBeTruthy();
    expect(typeof toolMsg!.content === "string" && toolMsg!.content).toContain(
      "hello-sub",
    );
  });
});

describe("SubagentRegistry (continuable children)", () => {
  let dir: string;
  let cfg: Config;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lh-subr-"));
    cfg = makeCfg(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function fakeRunner() {
    const calls: Array<{
      params: SubagentRunParams;
      resolve: (r: SubagentRunResult) => void;
    }> = [];
    const run = (params: SubagentRunParams) =>
      new Promise<SubagentRunResult>((resolve, reject) => {
        calls.push({ params, resolve });
        params.signal.addEventListener(
          "abort",
          () =>
            resolve({
              finalText: "",
              reason: "aborted",
              steps: 1,
              sessionFile: params.childSession!.file,
              sessionId: params.childSession!.id as unknown as string,
              child: params.childSession!,
            }),
          { once: true },
        );
        void reject;
      });
    return { calls, run };
  }

  const settledResult = (
    params: SubagentRunParams,
    finalText: string,
  ): SubagentRunResult => ({
    finalText,
    reason: "completed",
    steps: 3,
    sessionFile: params.childSession!.file,
    sessionId: params.childSession!.id as unknown as string,
    child: params.childSession!,
  });

  it("background start, steer while running, settle, reactivate, interrupt", async () => {
    const parent = Session.create(cfg);
    const { calls, run } = fakeRunner();
    const onSettled = vi.fn();
    const registry = new SubagentRegistry({ run, onSettled });
    const entry = registry.startBackground({
      cfg,
      parentSession: parent,
      description: "长任务",
      prompt: "开始长任务",
      mode: "spawn",
      depth: 0,
    });
    expect(entry.status).toBe("running");
    expect(registry.listFor(parent.id as string).map((e) => e.id)).toEqual([
      entry.id,
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].params.prompt).toBe("开始长任务");

    // Steering while running lands in the inbox (drained by the loop).
    expect(
      registry.sendMessage(parent.id as string, entry.id, "补充要求"),
    ).toEqual({ ok: true });
    expect(calls[0].params.steering?.()).toBe("补充要求");

    // Settle -> inactive + notification hook fires.
    calls[0].resolve(settledResult(calls[0].params, "做完了"));
    await vi.waitFor(() => expect(entry.status).toBe("inactive"));
    expect(entry.finalText).toBe("做完了");
    expect(onSettled).toHaveBeenCalledTimes(1);

    // Inactive -> send_message reactivates with the message as prompt.
    expect(
      registry.sendMessage(parent.id as string, entry.id, "继续下一阶段"),
    ).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(calls[1].params.prompt).toBe("继续下一阶段");
    expect(entry.status).toBe("running");

    // Parent can interrupt; runner observes the abort.
    expect(registry.interrupt(parent.id as string, entry.id).ok).toBe(true);
    await vi.waitFor(() => expect(entry.status).toBe("inactive"));
  });

  it("adjacency: siblings cannot message/interrupt; child can message parent", async () => {
    const parent = Session.create(cfg);
    const other = Session.create(cfg);
    const { run } = fakeRunner();
    const onChildMessage = vi.fn();
    const registry = new SubagentRegistry({ run, onChildMessage });
    const entry = registry.startBackground({
      cfg,
      parentSession: parent,
      description: "子任务",
      prompt: "做事",
      mode: "spawn",
      depth: 0,
    });
    expect(registry.sendMessage(other.id as string, entry.id, "hi").ok).toBe(
      false,
    );
    expect(registry.interrupt(other.id as string, entry.id).ok).toBe(false);
    expect(registry.sendMessage(parent.id as string, "nope", "hi").ok).toBe(
      false,
    );
    // Child -> direct parent is allowed.
    expect(
      registry.sendMessage(entry.id, parent.id as string, "需要补充信息"),
    ).toEqual({ ok: true });
    expect(onChildMessage).toHaveBeenCalledTimes(1);
    // Unknown interrupt target is an accepted no-op (DSH semantics).
    expect(registry.interrupt(parent.id as string, "nope").ok).toBe(true);
  });

  it("tools wiring: background start returns id, list/send control tools work", async () => {
    const parent = Session.create(cfg);
    const { calls, run } = fakeRunner();
    const registry = new SubagentRegistry({ run });
    const host = { registry, depth: 0 };
    const ctx = makeToolContext(cfg, new AbortController().signal, acceptAll);
    const sub = buildSubagentTool(cfg, parent, host);
    const started = await sub.execute(
      {
        description: "后台任务",
        prompt: "长任务内容写全一点",
        run_in_background: true,
      },
      ctx,
    );
    expect(started.content).toMatch(/^started subagent /);
    const id = started.content.replace("started subagent ", "").trim();
    expect(registry.get(id)?.status).toBe("running");
    expect(calls).toHaveLength(1);

    const controls = buildSubagentControlTools(cfg, parent, host);
    const list = controls.find((t) => t.name === "list_agents")!;
    const listed = await list.execute({}, ctx);
    expect(listed.content).toContain(id);
    expect(listed.content).toContain("[running]");

    const send = controls.find((t) => t.name === "send_message")!;
    const sent = await send.execute({ agent_id: id, message: "加速" }, ctx);
    expect(sent.content).toContain("message delivered");
    expect(registry.get(id)?.inbox).toContain("加速");
  });
});
