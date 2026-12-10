/**
 * Reducer contract: one event stream in, one render model out.
 *
 * These tests pin the behaviours that were real bugs during development:
 * streamed deltas must accumulate into ONE assistant message, a rotated id
 * starts a new one, and approval state is driven only by events.
 */
import { describe, expect, it } from "vitest";
import { EMPTY_STATE, type HarnessEvent } from "../types/harness";
import { reducer, type Action } from "./reducer";

const SESSION = "s-1";

function boot(): ReturnType<typeof reducer> {
  const created: HarnessEvent = {
    type: "session_created",
    sessionId: SESSION,
    title: "t",
    project: "p",
    cwd: "C:\\w",
    model: "m",
    at: 0,
  };
  return reducer(EMPTY_STATE, created);
}

function applyAll(state: ReturnType<typeof reducer>, actions: Action[]) {
  return actions.reduce(reducer, state);
}

describe("reducer: streamed text", () => {
  it("accumulates every delta of one message into a single node", () => {
    const text = "这是一个比较长的回复，会被拆成很多个 delta 陆续到达。";
    const actions: Action[] = Array.from(text).map((ch, i) => ({
      type: "message_delta",
      sessionId: SESSION,
      messageId: "a-1",
      role: "assistant" as const,
      channel: "text" as const,
      delta: ch,
      at: i,
    }));

    const state = applyAll(boot(), actions);
    const assistants = state.nodes.filter((n) => n.kind === "assistant");

    // The regression: one node per character.
    expect(assistants).toHaveLength(1);
    expect(assistants[0].kind === "assistant" && assistants[0].text).toBe(text);
  });

  it("starts a new node when the message id rotates (after a tool call)", () => {
    const state = applyAll(boot(), [
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "a-1",
        role: "assistant",
        channel: "text",
        delta: "第一段。",
        at: 0,
      },
      {
        type: "tool_call_start",
        sessionId: SESSION,
        callId: "c1",
        name: "bash",
        args: "{}",
        at: 1,
      },
      {
        type: "tool_call_end",
        sessionId: SESSION,
        callId: "c1",
        ok: true,
        summary: "ok",
        durationMs: 5,
        at: 2,
      },
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "a-2",
        role: "assistant",
        channel: "text",
        delta: "第二段。",
        at: 3,
      },
    ]);

    const assistants = state.nodes.filter((n) => n.kind === "assistant");
    expect(assistants).toHaveLength(2);
    expect(
      assistants.map((n) => (n.kind === "assistant" ? n.text : "")),
    ).toEqual(["第一段。", "第二段。"]);
  });

  it("keeps reasoning separate from visible text", () => {
    const state = applyAll(boot(), [
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "r-1",
        role: "assistant",
        channel: "reasoning",
        delta: "想一想",
        at: 0,
      },
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "a-1",
        role: "assistant",
        channel: "text",
        delta: "答案",
        at: 1,
      },
    ]);
    expect(state.nodes.map((n) => n.kind)).toEqual(["reasoning", "assistant"]);
  });
});

describe("reducer: approvals", () => {
  it("moves the session to awaiting_approval and resolves on decision", () => {
    let state = applyAll(boot(), [
      {
        type: "approval_request",
        sessionId: SESSION,
        approvalId: "ap-1",
        callId: "c1",
        toolName: "bash",
        reason: "rm -rf dist",
        danger: true,
        at: 0,
      },
    ]);
    expect(state.sessions[SESSION].status).toBe("awaiting_approval");

    const approval = state.nodes.find((n) => n.kind === "approval");
    expect(approval?.kind === "approval" && approval.status).toBe("waiting");

    state = reducer(state, { type: "ui/resolve_approval", approvalId: "ap-1", decision: "accept" });
    const resolved = state.nodes.find((n) => n.kind === "approval");
    expect(resolved?.kind === "approval" && resolved.status).toBe("resolved");
    expect(resolved?.kind === "approval" && resolved.decision).toBe("accept");
  });
});

describe("reducer: transport isolation", () => {
  it("reset clears the transcript but keeps sessions", () => {
    let state = applyAll(boot(), [
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "a-1",
        role: "assistant",
        channel: "text",
        delta: "第一句话",
        at: 0,
      },
    ]);
    expect(state.nodes.length).toBe(1);

    state = reducer(state, { type: "ui/reset" });
    expect(state.nodes).toEqual([]);
    expect(state.sessions[SESSION]).toBeDefined();
    expect(state.activeId).toBe(SESSION);
  });
});

describe("reducer: errors", () => {
  it("collapses identical consecutive failures from retries", () => {
    const err: Action = {
      type: "error",
      sessionId: SESSION,
      message: "402 Usage limit reached",
      retryable: true,
      at: 0,
    };
    const state = applyAll(boot(), [err, err, err]);
    expect(state.nodes.filter((n) => n.kind === "error")).toHaveLength(1);
    expect(state.sessions[SESSION].status).toBe("failed");
  });
});

describe("reducer: selection & provider config", () => {
  it("stores model, permission and reasoning selections", () => {
    let state = reducer(EMPTY_STATE, { type: "ui/set_model", modelId: "gpt-5" });
    expect(state.modelId).toBe("gpt-5");
    state = reducer(state, { type: "ui/set_permission", permissionId: "full" });
    expect(state.permissionId).toBe("full");
    state = reducer(state, { type: "ui/set_reasoning", reasoningId: "max" });
    expect(state.reasoningId).toBe("max");
    state = reducer(state, {
      type: "ui/set_provider_config",
      providerId: "openai",
      baseURL: "https://api.openai.com/v1",
    });
    expect(state.providerId).toBe("openai");
    expect(state.providerBaseURL).toBe("https://api.openai.com/v1");
  });

  it("ui/clear_nodes empties the timeline but keeps sessions", () => {
    const withNode = applyAll(boot(), [
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "a-1",
        role: "assistant",
        channel: "text",
        delta: "hi",
        at: 0,
      },
    ]);
    const cleared = reducer(withNode, { type: "ui/clear_nodes" });
    expect(cleared.nodes).toEqual([]);
    expect(cleared.sessions[SESSION]).toBeDefined();
    expect(cleared.runStartedAt).toBeNull();
  });

  it("queues per-file annotations and clears them after sending", () => {
    let state = reducer(EMPTY_STATE, {
      type: "ui/add_annotation",
      path: "src/a.ts",
      text: "这里注意空值",
    });
    state = reducer(state, {
      type: "ui/add_annotation",
      path: "src/a.ts",
      text: "补测试",
    });
    state = reducer(state, {
      type: "ui/add_annotation",
      path: "src/b.ts",
      text: "另一个文件",
    });
    expect(state.annotations["src/a.ts"]).toEqual([
      { text: "这里注意空值" },
      { text: "补测试" },
    ]);

    state = reducer(state, {
      type: "ui/add_annotation",
      path: "src/a.ts",
      text: "这一行有边界问题",
      line: 42,
    });
    expect(state.annotations["src/a.ts"]?.[2]).toEqual({ text: "这一行有边界问题", line: 42 });

    state = reducer(state, { type: "ui/remove_annotation", path: "src/a.ts", index: 0 });
    expect(state.annotations["src/a.ts"]?.[0]).toEqual({ text: "补测试" });

    state = reducer(state, { type: "ui/clear_annotations" });
    expect(state.annotations).toEqual({});
  });
});

describe("reducer: terminals", () => {
  it("tracks multiple terminals: newest activates, output never steals, close falls back", () => {
    let state = reducer(EMPTY_STATE, { type: "terminal_created", terminalId: "t-1", at: 0 });
    state = reducer(state, { type: "terminal_created", terminalId: "t-2", at: 1 });
    expect(state.terminalIds).toEqual(["t-1", "t-2"]);
    expect(state.activeTerminalId).toBe("t-2");

    // Output for the inactive terminal (or the synthetic mirror id) must
    // not change which terminal is rendered.
    state = reducer(state, { type: "terminal_output", terminalId: "t-1", data: "hi", at: 2 });
    state = reducer(state, { type: "terminal_output", terminalId: "term-1", data: "mirror", at: 3 });
    expect(state.activeTerminalId).toBe("t-2");
    expect(state.terminals["t-1"]).toEqual(["hi"]);

    state = reducer(state, { type: "terminal_activated", terminalId: "t-1" });
    expect(state.activeTerminalId).toBe("t-1");

    state = reducer(state, { type: "terminal_closed", terminalId: "t-1" });
    expect(state.terminalIds).toEqual(["t-2"]);
    expect(state.activeTerminalId).toBe("t-2");
    expect(state.terminals["t-1"]).toBeUndefined();

    state = reducer(state, { type: "terminal_closed", terminalId: "t-2" });
    expect(state.terminalIds).toEqual([]);
    expect(state.activeTerminalId).toBeNull();
  });

  it("ignores activation/close for unknown terminal ids", () => {
    const state = reducer(EMPTY_STATE, { type: "terminal_activated", terminalId: "nope" });
    expect(state).toBe(EMPTY_STATE);
    const closed = reducer(EMPTY_STATE, { type: "terminal_closed", terminalId: "nope" });
    expect(closed).toBe(EMPTY_STATE);
  });
});
