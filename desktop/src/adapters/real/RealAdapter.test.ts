import { describe, expect, it } from "vitest";
import { mapUpdate, MessageAssembler } from "./RealAdapter";

const S = "s-1";

describe("mapUpdate", () => {
  it("accumulates text deltas under one stable message id", () => {
    const ids = new MessageAssembler();
    const a = mapUpdate(S, { type: "text_delta", delta: "你好" }, 1, ids);
    const b = mapUpdate(S, { type: "text_delta", delta: "世界" }, 2, ids);
    expect(a[0].type).toBe("message_delta");
    expect(b[0].type).toBe("message_delta");
    if (a[0].type === "message_delta" && b[0].type === "message_delta") {
      expect(b[0].messageId).toBe(a[0].messageId);
      expect(b[0].delta).toBe("世界");
    }
  });

  it("rotates the assistant id after a tool call", () => {
    const ids = new MessageAssembler();
    const before = mapUpdate(S, { type: "text_delta", delta: "a" }, 1, ids)[0];
    const tool = mapUpdate(
      S,
      { type: "tool_start", callId: "c1", name: "bash", args: "{}" },
      2,
      ids,
    );
    const after = mapUpdate(S, { type: "text_delta", delta: "b" }, 3, ids)[0];
    expect(tool[0].type).toBe("tool_call_start");
    if (before.type === "message_delta" && after.type === "message_delta") {
      expect(after.messageId).not.toBe(before.messageId);
    }
  });

  it("maps replayed user_message updates to user deltas", () => {
    const ids = new MessageAssembler();
    const out = mapUpdate(S, { type: "user_message", text: "历史问题" }, 5, ids);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "message_delta", role: "user", delta: "历史问题" });
  });

  it("keeps sent images on replayed user messages as data-URL attachments", () => {
    const ids = new MessageAssembler();
    const out = mapUpdate(
      S,
      {
        type: "user_message",
        text: "看这张图",
        images: [{ data: "QUJD", mimeType: "image/png" }],
      },
      6,
      ids,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      type: "message_delta",
      role: "user",
      delta: "看这张图",
      attachments: [
        { kind: "image", name: "图片 1", dataUrl: "data:image/png;base64,QUJD" },
      ],
    });
    // Image-only messages still emit (empty text, image attached).
    const imgOnly = mapUpdate(
      S,
      { type: "user_message", text: "", images: [{ data: "QUJD", mimeType: "image/jpeg" }] },
      7,
      ids,
    );
    expect(imgOnly).toHaveLength(1);
    expect(imgOnly[0]).toMatchObject({
      attachments: [{ dataUrl: "data:image/jpeg;base64,QUJD" }],
    });
  });

  it("ignores approval_request updates (handled by the dedicated request)", () => {
    const ids = new MessageAssembler();
    expect(mapUpdate(S, { type: "approval_request" }, 1, ids)).toEqual([]);
  });

  it("maps notice updates (e.g. truncated history replay) to notice events", () => {
    const ids = new MessageAssembler();
    const out = mapUpdate(S, { type: "notice", level: "info", message: "仅显示最近 300 条" }, 7, ids);
    expect(out[0]).toMatchObject({ type: "notice", level: "info", message: "仅显示最近 300 条" });
    expect(mapUpdate(S, { type: "notice", message: "" }, 8, ids)).toEqual([]);
  });

  it("maps adapter retry updates to a warn notice (visible backoff, not a silent spinner)", () => {
    const ids = new MessageAssembler();
    const out = mapUpdate(S, { type: "retry", attempt: 2, maxRetries: 4, delayMs: 2000 }, 7, ids);
    expect(out[0]).toMatchObject({
      type: "notice",
      level: "warn",
      sessionId: S,
      message: "请求失败，正在自动重试 2/4（2s 后重试）",
    });
    const http = mapUpdate(
      S,
      { type: "retry", attempt: 1, maxRetries: 4, delayMs: 1000, status: 503 },
      8,
      ids,
    );
    expect(http[0]).toMatchObject({
      type: "notice",
      message: "请求失败，正在自动重试 1/4（1s 后重试，HTTP 503）",
    });
    // Degenerate payloads stay silent instead of rendering "0/0".
    expect(mapUpdate(S, { type: "retry" }, 9, ids)).toEqual([]);
    expect(mapUpdate(S, { type: "retry", attempt: 0, maxRetries: 0 }, 10, ids)).toEqual([]);
  });

  it("maps session_title updates to a title change event", () => {
    const ids = new MessageAssembler();
    const out = mapUpdate(S, { type: "session_title", title: "修复登录过期" }, 9, ids);
    expect(out[0]).toMatchObject({
      type: "session_title_changed",
      sessionId: S,
      title: "修复登录过期",
    });
    expect(mapUpdate(S, { type: "session_title", title: "  " }, 10, ids)).toEqual([]);
  });

  it("maps agent_end (not turn_end) to an idle status change", () => {
    const ids = new MessageAssembler();
    // turn_end is per-iteration inside a continuing run: it must not
    // idle the session (that killed the run clock mid-run).
    expect(mapUpdate(S, { type: "turn_end", reason: "completed" }, 9, ids)).toEqual([]);
    const out = mapUpdate(S, { type: "agent_end", reason: "completed" }, 10, ids);
    expect(out[0]).toMatchObject({ type: "status_change", status: "idle" });
    const again = mapUpdate(S, { type: "turn_start" }, 11, ids);
    expect(again[0]).toMatchObject({ type: "status_change", status: "running" });
  });
});
