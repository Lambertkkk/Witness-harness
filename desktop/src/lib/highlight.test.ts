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

  it("block comments still tokenize as comments", () => {
    const segs = flat("/* hello */ const x = 1;");
    expect(segs.find((s) => s.text.includes("hello"))?.kind).toBe("comment");
  });
});
