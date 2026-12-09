import { describe, expect, it } from "vitest";
import { highlightCode } from "./highlight";

function kindsOf(lines: ReturnType<typeof highlightCode>, line: number) {
  return new Set(lines[line].map((s) => s.kind));
}

function reconstruct(lines: ReturnType<typeof highlightCode>): string {
  return lines.map((l) => l.map((s) => s.text).join("")).join("\n");
}

describe("highlightCode", () => {
  it("classifies keywords, strings, numbers and calls", () => {
    const code = 'const x = await cache.get("key", 42)';
    const lines = highlightCode(code, "ts");
    expect(reconstruct(lines)).toBe(code);
    const kinds = kindsOf(lines, 0);
    expect(kinds.has("keyword")).toBe(true);
    expect(kinds.has("string")).toBe(true);
    expect(kinds.has("number")).toBe(true);
    expect(kinds.has("fn")).toBe(true);
    const fnSeg = lines[0].find((s) => s.kind === "fn");
    expect(fnSeg?.text).toBe("get");
  });

  it("handles block comments spanning lines", () => {
    const code = "/* first\nsecond */ const y = 1";
    const lines = highlightCode(code, "ts");
    expect(reconstruct(lines)).toBe(code);
    expect(kindsOf(lines, 0).has("comment")).toBe(true);
    expect(kindsOf(lines, 1).has("comment")).toBe(true);
    expect(kindsOf(lines, 1).has("keyword")).toBe(true);
  });

  it("treats # as a comment only in hash-comment languages", () => {
    const py = highlightCode("# hello\nx = 1", "python");
    expect(kindsOf(py, 0).has("comment")).toBe(true);
    const ts = highlightCode("#not-a-comment", "ts");
    expect(kindsOf(ts, 0).has("comment")).toBe(false);
  });

  it("keeps escaped quotes inside a single string segment", () => {
    const lines = highlightCode(`const s = 'a\\'b'`, "ts");
    const strings = lines[0].filter((s) => s.kind === "string");
    expect(strings.map((s) => s.text).join("")).toBe(`'a\\'b'`);
  });
});
