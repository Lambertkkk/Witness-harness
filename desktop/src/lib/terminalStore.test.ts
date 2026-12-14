import { describe, expect, it, vi } from "vitest";
import {
  appendTerminalOutput,
  clearTerminalBuffer,
  getTerminalChunks,
  getTerminalDropped,
  subscribeTerminalChunks,
} from "./terminalStore";

describe("terminalStore", () => {
  it("appends per terminal and notifies only its subscribers", () => {
    const onT1 = vi.fn();
    const onT2 = vi.fn();
    const off1 = subscribeTerminalChunks("ts-1", onT1);
    const off2 = subscribeTerminalChunks("ts-2", onT2);
    appendTerminalOutput("ts-1", "hello");
    expect(getTerminalChunks("ts-1")).toEqual(["hello"]);
    expect(onT1).toHaveBeenCalledTimes(1);
    expect(onT2).not.toHaveBeenCalled();
    expect(getTerminalChunks("ts-unknown")).toEqual([]);
    expect(getTerminalChunks(null)).toEqual([]);
    off1();
    off2();
  });

  it("caps at 2000 chunks and clears on close", () => {
    for (let i = 0; i < 2005; i++) appendTerminalOutput("ts-cap", `c${i}`);
    const chunks = getTerminalChunks("ts-cap");
    expect(chunks.length).toBe(2000);
    expect(chunks[0]).toBe("c5");
    clearTerminalBuffer("ts-cap");
    expect(getTerminalChunks("ts-cap")).toEqual([]);
  });

  it("exposes an absolute dropped offset so consumers don't freeze at the cap", () => {
    // Regression: the panel consumed by relative index; once the
    // window slid at 2000 chunks, writtenRef == length forever and
    // no further output reached xterm.
    for (let i = 0; i < 2005; i++) appendTerminalOutput("ts-drop", `c${i}`);
    expect(getTerminalDropped("ts-drop")).toBe(5);
    expect(getTerminalChunks("ts-drop")[0]).toBe("c5");
    // Consumer math: absolute written=2005 -> start=2005-5=2000=len.
    appendTerminalOutput("ts-drop", "c2005");
    expect(getTerminalDropped("ts-drop")).toBe(6);
    expect(getTerminalChunks("ts-drop").slice(2005 - 6)).toEqual(["c2005"]);
    clearTerminalBuffer("ts-drop");
    expect(getTerminalDropped("ts-drop")).toBe(0);
  });

  it("byte cap trims oldest chunks even under the chunk cap", () => {
    const big = "x".repeat(512 * 1024);
    appendTerminalOutput("ts-bytes", big);
    appendTerminalOutput("ts-bytes", big);
    appendTerminalOutput("ts-bytes", big);
    appendTerminalOutput("ts-bytes", big);
    appendTerminalOutput("ts-bytes", big);
    const chunks = getTerminalChunks("ts-bytes");
    const total = chunks.reduce((n, c) => n + c.length, 0);
    expect(total).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(getTerminalDropped("ts-bytes")).toBeGreaterThan(0);
    clearTerminalBuffer("ts-bytes");
  });

  it("snapshot reference is stable between appends", () => {
    appendTerminalOutput("ts-snap", "x");
    const first = getTerminalChunks("ts-snap");
    expect(first).toBe(getTerminalChunks("ts-snap"));
    appendTerminalOutput("ts-snap", "y");
    const second = getTerminalChunks("ts-snap");
    expect(second).not.toBe(first);
    expect(second).toEqual(["x", "y"]);
    // Earlier snapshot is not mutated by later appends.
    expect(first).toEqual(["x"]);
    clearTerminalBuffer("ts-snap");
  });
});
