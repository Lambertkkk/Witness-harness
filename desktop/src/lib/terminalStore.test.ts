import { describe, expect, it, vi } from "vitest";
import {
  appendTerminalOutput,
  clearTerminalBuffer,
  getTerminalChunks,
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

  it("snapshot reference is stable between appends", () => {
    appendTerminalOutput("ts-snap", "x");
    expect(getTerminalChunks("ts-snap")).toBe(getTerminalChunks("ts-snap"));
    clearTerminalBuffer("ts-snap");
  });
});
