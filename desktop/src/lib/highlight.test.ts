import { describe, expect, it } from "vitest";
import { highlightCode } from "./highlight";

function flat(src: string) {
  return highlightCode(src, "ts").flat();
}

describe("highlightCode token boundaries", () => {
  it("keeps URLs inside strings as string, not comment", () => {
    const segs = flat('const u = "http://example.com/x"; // real');
    const url = segs.find((s) => s.text.includes("http://"));
    expect(url?.kind).toBe("string");
    expect(url?.text).toContain("http://example.com/x");
    const comment = segs.find((s) => s.text.includes("real"));
    expect(comment?.kind).toBe("comment");
  });

  it("keeps /* inside a string as string", () => {
    const segs = flat('const s = "/* not a comment */"; let x = 1;');
    const str = segs.find((s) => s.text.includes("not a comment"));
    expect(str?.kind).toBe("string");
    expect(segs.some((s) => s.kind === "comment")).toBe(false);
  });

  it("does not treat an unquoted URL's // as a comment", () => {
    const segs = highlightCode("curl https://example.com/path --data x", "bash").flat();
    expect(segs.some((s) => s.kind === "comment")).toBe(false);
  });

  it("unclosed /* colors only to end of line", () => {
    const segs = flat("let x = /* oops\nlet y = 2;");
    const yLine = segs.find((s) => s.text.includes("let y"));
    expect(yLine?.kind).not.toBe("comment");
  });

  it("block comments still tokenize as comments", () => {
    const segs = flat("/* hello */ const x = 1;");
    expect(segs.find((s) => s.text.includes("hello"))?.kind).toBe("comment");
  });

  it("handles a large fenced block without quadratic blow-up", () => {
    // Regression: tokenizing via exec(slice(i)) copied/scanned the
    // remaining block per token, freezing session switches whose
    // history contained large code blocks. The 5s vitest timeout
    // is the (generous) bound; linear scanning finishes in ms.
    const line = "const value123 = computeSomething(argument456, \"text789\"); // note012\n";
    const src = line.repeat(3000);
    const lines = highlightCode(src, "ts");
    expect(lines.length).toBeGreaterThan(1000);
    expect(lines.flat().some((s) => s.kind === "keyword" && s.text === "const")).toBe(true);
    expect(lines.flat().some((s) => s.kind === "comment")).toBe(true);
  });
});
