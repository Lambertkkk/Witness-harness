import { describe, expect, it } from "vitest";
import { MessageAssembler, mapUpdate } from "./RealAdapter";
import { reducer } from "../../state/reducer";
import { EMPTY_STATE, type AssistantNode } from "../../types/harness";

const FULL =
  "在块体材料里，带隙是材料的固有属性（CdSe 就是 1.74 eV，改不了）。\n\n但当颗粒小到**几纳米**，事情变了：激子的「活动范围」被物理限制住了，这叫**量子限域（quantum confinement）**。\n\n**比喻**：把一根吉他弦两端按紧，按得越短（弦越短），音调越高（频率越高）。电子被关在更小的盒子里，能级间隔就变大。";

function chunkText(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  let n = 1;
  while (i < s.length) {
    out.push(s.slice(i, i + n));
    i += n;
    n = (n % 4) + 1;
  }
  return out;
}

describe("live delta assembly (tmp probe)", () => {
  it("text-only deltas reconstruct the full message", () => {
    const ids = new MessageAssembler();
    let state = reducer(EMPTY_STATE, {
      type: "session_created",
      sessionId: "s1",
      title: "t",
      project: "p",
      cwd: "C:\\w",
      model: "m",
      at: 0,
      activate: true,
    } as never);
    let at = 0;
    for (const chunk of chunkText(FULL)) {
      for (const e of mapUpdate("s1", { type: "text_delta", delta: chunk }, at++, ids)) {
        state = reducer(state, e as never);
      }
    }
    const texts = state.nodes
      .filter((n): n is AssistantNode => n.kind === "assistant")
      .map((n) => n.text)
      .join("");
    expect(texts).toBe(FULL);
  });

  it("interleaved reasoning deltas do not lose text", () => {
    const ids = new MessageAssembler();
    let state = reducer(EMPTY_STATE, {
      type: "session_created",
      sessionId: "s1",
      title: "t",
      project: "p",
      cwd: "C:\\w",
      model: "m",
      at: 0,
      activate: true,
    } as never);
    let at = 0;
    const chunks = chunkText(FULL);
    chunks.forEach((chunk, idx) => {
      if (idx % 3 === 0) {
        for (const e of mapUpdate("s1", { type: "reasoning_delta", delta: "想" }, at++, ids)) {
          state = reducer(state, e as never);
        }
      }
      for (const e of mapUpdate("s1", { type: "text_delta", delta: chunk }, at++, ids)) {
        state = reducer(state, e as never);
      }
    });
    const texts = state.nodes
      .filter((n): n is AssistantNode => n.kind === "assistant")
      .map((n) => n.text)
      .join("");
    expect(texts).toBe(FULL);
  });

  it("text_final heals dropped deltas at step end", () => {
    const ids = new MessageAssembler();
    let state = reducer(EMPTY_STATE, {
      type: "session_created",
      sessionId: "s1",
      title: "t",
      project: "p",
      cwd: "C:\\w",
      model: "m",
      at: 0,
      activate: true,
    } as never);
    let at = 0;
    // Simulate transport loss: every other chunk never arrives.
    for (const [i, chunk] of chunkText(FULL).entries()) {
      if (i % 2 === 1) continue;
      for (const e of mapUpdate("s1", { type: "text_delta", delta: chunk }, at++, ids)) {
        state = reducer(state, e as never);
      }
    }
    const before = state.nodes
      .filter((n): n is AssistantNode => n.kind === "assistant")
      .map((n) => n.text)
      .join("");
    expect(before).not.toBe(FULL);
    for (const e of mapUpdate("s1", { type: "text_final", text: FULL }, at++, ids)) {
      state = reducer(state, e as never);
    }
    const after = state.nodes
      .filter((n): n is AssistantNode => n.kind === "assistant")
      .map((n) => n.text)
      .join("");
    expect(after).toBe(FULL);
  });
});
