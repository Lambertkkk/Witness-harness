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

describe("reducer: reasoning blocks stop streaming when the next phase begins", () => {
  const reasoning = (messageId: string, delta: string, at: number) =>
    ({
      type: "message_delta",
      sessionId: SESSION,
      messageId,
      role: "assistant",
      channel: "reasoning",
      delta,
      at,
    }) as const;

  it("settles the previous reasoning block on a new block, tool call and text", () => {
    let state = applyAll(boot(), [reasoning("r-1", "先想想", 0)]);
    let blocks = state.nodes.filter((n) => n.kind === "reasoning");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind === "reasoning" && blocks[0].streaming).toBe(true);

    // A rotated reasoning id ends the previous block.
    state = applyAll(state, [reasoning("r-2", "再想想", 1)]);
    blocks = state.nodes.filter((n) => n.kind === "reasoning");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind === "reasoning" && blocks[0].streaming).toBe(false);
    expect(blocks[1]?.kind === "reasoning" && blocks[1].streaming).toBe(true);

    // A tool call ends thinking.
    state = reducer(state, {
      type: "tool_call_start",
      sessionId: SESSION,
      callId: "c-1",
      name: "bash",
      args: "{}",
      at: 2,
    });
    blocks = state.nodes.filter((n) => n.kind === "reasoning");
    expect(blocks.every((b) => b.kind !== "reasoning" || !b.streaming)).toBe(true);

    // New thinking after the tool, then assistant text ends it again.
    state = applyAll(state, [
      reasoning("r-3", "结果出来了", 3),
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "a-1",
        role: "assistant",
        channel: "text",
        delta: "完成。",
        at: 4,
      },
    ]);
    blocks = state.nodes.filter((n) => n.kind === "reasoning");
    expect(blocks.every((b) => b.kind !== "reasoning" || !b.streaming)).toBe(true);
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

  it("approval_resolved decline returns an awaiting session to running (turn continues)", () => {
    const awaiting = applyAll(boot(), [
      {
        type: "approval_request",
        sessionId: SESSION,
        approvalId: "ap-2",
        callId: "c2",
        toolName: "bash",
        reason: "git push",
        danger: true,
        at: 0,
      },
    ]);
    expect(awaiting.runStartedAt).toBeNull();
    const state = reducer(awaiting, {
      type: "approval_resolved",
      sessionId: SESSION,
      approvalId: "ap-2",
      decision: "decline",
      at: 1,
    });
    // awaiting_approval proves a turn is in flight regardless of the
    // run clock (which a session-switch round-trip may have cleared):
    // a decline hands the refusal to the model and the turn continues.
    expect(state.sessions[SESSION].status).toBe("running");
    const resolved = state.nodes.find((n) => n.kind === "approval");
    expect(resolved?.kind === "approval" && resolved.decision).toBe("decline");
  });

  it("approval_resolved cancel lands on idle even mid-turn", () => {
    let state = applyAll(boot(), [
      { type: "status_change", sessionId: SESSION, status: "running", at: 0 },
      {
        type: "approval_request",
        sessionId: SESSION,
        approvalId: "ap-3",
        callId: "c3",
        toolName: "bash",
        reason: "rm -rf dist",
        danger: true,
        at: 1,
      },
    ]);
    expect(state.runStartedAt).not.toBeNull();
    state = reducer(state, {
      type: "approval_resolved",
      sessionId: SESSION,
      approvalId: "ap-3",
      decision: "cancel",
      at: 2,
    });
    expect(state.sessions[SESSION].status).toBe("idle");
  });

  it("approval_resolved for an unknown id is a no-op (same reference)", () => {
    const state = boot();
    const next = reducer(state, {
      type: "approval_resolved",
      sessionId: SESSION,
      approvalId: "ap-ghost",
      decision: "decline",
      at: 0,
    });
    expect(next).toBe(state);
  });

  it("sessions_listed flips the listed gate exactly once", () => {
    const state = boot();
    expect(state.listed).toBe(false);
    const listed = reducer(state, { type: "sessions_listed" });
    expect(listed.listed).toBe(true);
    expect(reducer(listed, { type: "sessions_listed" })).toBe(listed);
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
      fatal: true,
      at: 0,
    };
    // Fatal marks failed only while a turn is in flight.
    const running = applyAll(boot(), [
      { type: "status_change", sessionId: SESSION, status: "running", at: 0 },
    ]);
    const state = applyAll(running, [err, err, err]);
    expect(state.nodes.filter((n) => n.kind === "error")).toHaveLength(1);
    expect(state.sessions[SESSION].status).toBe("failed");
    expect(state.runStartedAt).toBeNull();
  });

  it("collapses identical consecutive retry notices (per-function schedules repeat)", () => {
    const notice: Action = {
      type: "notice",
      sessionId: SESSION,
      level: "warn",
      message: "请求失败，正在自动重试 1/4（1s 后重试）",
      at: 0,
    };
    const state = applyAll(boot(), [notice, notice, notice]);
    expect(state.nodes.filter((n) => n.kind === "notice")).toHaveLength(1);
  });

  it("late fatal on an idle session does not rewrite it to failed", () => {
    const err: Action = {
      type: "error",
      sessionId: SESSION,
      message: "402 Usage limit reached",
      retryable: true,
      fatal: true,
      at: 0,
    };
    const state = applyAll(boot(), [err]);
    expect(state.sessions[SESSION].status).toBe("idle");
  });
});

describe("reducer: resume & switching", () => {
  it("resume_failed surfaces the reason on the fallback view", () => {
    const other: HarnessEvent = {
      type: "session_created",
      sessionId: "s-2",
      title: "t2",
      project: "p",
      cwd: "C:\\w",
      model: "m",
      at: 0,
    };
    let state = reducer(boot(), other);
    state = reducer(state, { type: "ui/select_session", sessionId: SESSION });
    state = reducer(state, {
      type: "resume_failed",
      sessionId: SESSION,
      previousId: "s-2",
      reason: "session log not found",
      at: 5,
    });
    expect(state.activeId).toBe("s-2");
    const errs = state.nodes.filter((n) => n.kind === "error");
    expect(errs).toHaveLength(1);
    expect(errs[0]!.kind === "error" && errs[0]!.message).toContain("session log not found");
  });

  it("select_session then clear_nodes keeps resuming=true until history lands", () => {
    let state = reducer(boot(), { type: "ui/select_session", sessionId: SESSION });
    expect(state.resuming).toBe(true);
    state = reducer(state, { type: "ui/clear_nodes" });
    expect(state.resuming).toBe(true);
    state = reducer(state, {
      type: "history_page",
      sessionId: SESSION,
      total: 0,
      hasMore: false,
      oldestIndex: 0,
    });
    expect(state.resuming).toBe(false);
  });

  it("selecting an awaiting_approval session anchors a run clock", () => {
    let state = applyAll(boot(), [
      { type: "status_change", sessionId: SESSION, status: "running", at: 10 },
      {
        type: "approval_request",
        sessionId: SESSION,
        approvalId: "ap-9",
        callId: "c9",
        toolName: "bash",
        reason: "x",
        danger: false,
        at: 10,
      },
    ]);
    state = applyAll(state, [
      { type: "session_created", sessionId: "s-3", title: "t3", project: "p", cwd: "C:\\w", model: "m", at: 0 },
      { type: "ui/select_session", sessionId: SESSION },
    ]);
    expect(state.sessions[SESSION].status).toBe("awaiting_approval");
    expect(state.runStartedAt).not.toBeNull();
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
    // The endpoint is owned by the provider it was saved under, so a
    // later selection never sends it to a different provider's gateway.
    expect(state.providerBaseURLOwner).toBe("openai");
    // Sandbox tiers: trusted is the default, each tier sticks as-is.
    expect(state.sandboxMode).toBe("trusted");
    state = reducer(state, { type: "ui/set_sandbox", sandboxMode: "off" });
    expect(state.sandboxMode).toBe("off");
    state = reducer(state, { type: "ui/set_sandbox", sandboxMode: "workspace" });
    expect(state.sandboxMode).toBe("workspace");
    // Browser panel auto-open defaults off (background browsing).
    expect(state.browserAutoOpen).toBe(false);
    state = reducer(state, { type: "ui/set_browser_auto_open", autoOpen: true });
    expect(state.browserAutoOpen).toBe(true);
    // Prompt mode: only "expert" sticks; anything else is minimal.
    state = reducer(state, { type: "ui/set_mode", modeId: "expert" });
    expect(state.modeId).toBe("expert");
    state = reducer(state, { type: "ui/set_mode", modeId: "bogus" });
    expect(state.modeId).toBe("minimal");
    // Default model: settable, blank ids ignored.
    state = reducer(state, {
      type: "ui/set_default_model",
      providerId: "trae",
      modelId: "glm-5.2",
    });
    expect(state.defaultProviderId).toBe("trae");
    expect(state.defaultModelId).toBe("glm-5.2");
    state = reducer(state, {
      type: "ui/set_default_model",
      providerId: "trae",
      modelId: "  ",
    });
    expect(state.defaultModelId).toBe("glm-5.2");
  });

  it("activating a brand-new session clears the previous transcript/state (reconnect regression)", () => {
    const withNode = applyAll(boot(), [
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "u-1",
        role: "user",
        channel: "text",
        delta: "旧会话内容",
        at: 0,
      },
      {
        type: "status_change",
        sessionId: SESSION,
        status: "running",
        at: 1,
      },
    ]);
    expect(withNode.nodes.length).toBeGreaterThan(0);
    expect(withNode.runStartedAt).not.toBeNull();
    const switched = reducer(withNode, {
      type: "session_created",
      sessionId: "s-new",
      title: "workspace",
      project: "workspace",
      cwd: "C:\\w",
      model: "m",
      at: 2,
      activate: true,
    });
    expect(switched.activeId).toBe("s-new");
    expect(switched.nodes).toEqual([]);
    expect(switched.runStartedAt).toBeNull();
    expect(switched.todos).toEqual([]);
    expect(switched.historyHasMore).toBe(false);
  });

  it("selecting an idle session drops the previous session's run clock and todos", () => {
    let state = applyAll(boot(), [
      {
        type: "status_change",
        sessionId: SESSION,
        status: "running",
        at: 5,
      },
      {
        type: "todos_changed",
        sessionId: SESSION,
        todos: [{ content: "t", status: "pending" }],
        at: 5,
      },
    ]);
    expect(state.runStartedAt).toBe(5);
    state = reducer(state, {
      type: "session_created",
      sessionId: "s-idle",
      title: "idle",
      project: "p",
      cwd: "/ws",
      model: "m",
      at: 6,
    });
    state = reducer(state, { type: "ui/select_session", sessionId: "s-idle" });
    expect(state.runStartedAt).toBeNull();
    expect(state.todos).toEqual([]);
  });

  it("ui/reset clears terminal ids too (no dangling tabs)", () => {
    let state = reducer(EMPTY_STATE, { type: "terminal_created", terminalId: "t-1", at: 0 });
    state = reducer(state, { type: "ui/reset" });
    expect(state.terminalIds).toEqual([]);
    expect(state.activeTerminalId).toBeNull();
  });

  it("settleStreaming marks still-running tools aborted, not ok", async () => {
    const { settleStreaming } = await import("./reducer");
    const nodes = settleStreaming([
      {
        kind: "tool",
        key: "k1",
        callId: "c1",
        name: "bash",
        args: "{}",
        output: "",
        status: "running",
        at: 0,
      },
    ]);
    expect(nodes[0].kind === "tool" && nodes[0].status).toBe("aborted");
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

  it("renames a session, drops its snippet, and toggles unread (cleared on select)", () => {
    const withSnippet = reducer(boot(), {
      type: "session_created",
      sessionId: SESSION,
      title: "旧标题",
      project: "workspace",
      cwd: "/ws",
      model: "m",
      snippet: "搜索残片",
      at: 1,
    });
    const unread = reducer(withSnippet, {
      type: "ui/unread_session",
      sessionId: SESSION,
      unread: true,
    });
    expect(unread.sessions[SESSION]?.unread).toBe(true);

    const renamed = reducer(unread, {
      type: "ui/rename_session",
      sessionId: SESSION,
      title: "  新标题  ",
    });
    expect(renamed.sessions[SESSION]?.title).toBe("新标题");
    expect(renamed.sessions[SESSION]?.snippet).toBeUndefined();
    expect(renamed.sessions[SESSION]?.unread).toBe(true);

    const blank = reducer(renamed, {
      type: "ui/rename_session",
      sessionId: SESSION,
      title: "   ",
    });
    expect(blank.sessions[SESSION]?.title).toBe("新标题");

    const selected = reducer(renamed, { type: "ui/select_session", sessionId: SESSION });
    expect(selected.activeId).toBe(SESSION);
    expect(selected.sessions[SESSION]?.unread).toBe(false);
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

    // Output lives in the external terminal store now (not reducer
    // state); creation/activation semantics are unchanged.
    expect(state.activeTerminalId).toBe("t-2");

    state = reducer(state, { type: "terminal_activated", terminalId: "t-1" });
    expect(state.activeTerminalId).toBe("t-1");

    state = reducer(state, { type: "terminal_closed", terminalId: "t-1" });
    expect(state.terminalIds).toEqual(["t-2"]);
    expect(state.activeTerminalId).toBe("t-2");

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

describe("reducer: sent images in history", () => {
  it("keeps image attachments on user nodes and merges them across folded deltas", () => {
    const state = applyAll(boot(), [
      {
        type: "message_delta",
        sessionId: SESSION,
        messageId: "u-1",
        role: "user",
        channel: "text",
        delta: "看图",
        at: 0,
        attachments: [
          { path: "shots/a.png", name: "a.png", kind: "image" },
        ],
      },
      {
        // Consecutive replay chunk folds into the same node; its
        // attachment must merge in, not drop.
        type: "message_delta",
        sessionId: SESSION,
        messageId: "u-2",
        role: "user",
        channel: "text",
        delta: "还有这张",
        at: 1,
        attachments: [
          {
            path: "image-1.png",
            name: "图片 1",
            kind: "image",
            dataUrl: "data:image/png;base64,QUJD",
          },
        ],
      },
    ]);
    const users = state.nodes.filter((n) => n.kind === "user");
    expect(users).toHaveLength(1);
    const u = users[0];
    expect(u.kind === "user" && u.text).toBe("看图\n\n还有这张");
    expect(u.kind === "user" && u.attachments).toHaveLength(2);
    // Relative live path resolved against the session cwd (C:\w).
    expect(u.kind === "user" && u.attachments[0].path).toBe("C:\\w/shots/a.png");
    // Inline replay bytes pass through untouched.
    expect(u.kind === "user" && u.attachments[1].dataUrl).toBe(
      "data:image/png;base64,QUJD",
    );
  });
});
