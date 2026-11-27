/**
 * ADR 0029 — edit_file degrades through three normalisations instead of failing
 * on the first invisible difference.
 *
 * The invariant that matters: every level must match EXACTLY ONCE. Editing the
 * wrong occurrence silently corrupts code, which is far worse than asking the
 * model to re-read the file.
 */
import { describe, it, expect } from "vitest";
import { locateForEdit, formatEditSnippet } from "../src/tools/filesystem.js";

describe("locateForEdit (ADR 0029)", () => {
  it("level 0: exact match is reported as exact", () => {
    const hay = "const a = 1;\nconst b = 2;\n";
    const r = locateForEdit(hay, "const b = 2;");
    expect(r.count).toBe(1);
    expect(r.mode).toBe("exact");
    expect(hay.slice(r.index, r.index + r.length)).toBe("const b = 2;");
  });

  it("level 1: tolerates a trailing space the model omitted", () => {
    const hay = "const a = 1;   \nconst b = 2;\n";
    const r = locateForEdit(hay, "const a = 1;\nconst b = 2;");
    expect(r.count).toBe(1);
    expect(r.mode).toBe("行尾空白");
    // The span must cover the ORIGINAL text, trailing spaces included.
    expect(hay.slice(r.index, r.index + r.length)).toBe(
      "const a = 1;   \nconst b = 2;",
    );
  });

  it("level 2: tolerates CRLF in the file when the model sends LF", () => {
    const hay = "line one\r\nline two\r\n";
    const r = locateForEdit(hay, "line one\nline two");
    expect(r.count).toBe(1);
    expect(r.mode).toBe("换行符");
    expect(hay.slice(r.index, r.index + r.length)).toBe("line one\r\nline two");
  });

  it("level 3: tolerates a shifted indent", () => {
    // The model sends 2 spaces where the file has 4. Note "  return 1;" IS a
    // substring of "    return 1;", so this only reaches level 3 because the
    // needle spans two lines and the indentation of both differs.
    const hay = "function f() {\n    return 1;\n}\n";
    const r = locateForEdit(hay, "  function f() {\n  return 1;");
    expect(r.count).toBe(1);
    expect(r.mode).toBe("缩进");
    expect(hay.slice(r.index, r.index + r.length)).toBe(
      "function f() {\n    return 1;",
    );
  });

  it("REFUSES an ambiguous fuzzy match instead of guessing", () => {
    // Two identical lines; after trimming, both match. Must not pick one.
    const hay = "  x = 1;\n  x = 1;\n";
    const r = locateForEdit(hay, "x = 1;");
    expect(r.count).not.toBe(1);
  });

  it("reports 0 when the text genuinely is not there", () => {
    const r = locateForEdit("const a = 1;\n", "nothing like this");
    expect(r.count).toBe(0);
    expect(r.mode).toBe("none");
  });

  it("exact match wins over a fuzzy one elsewhere", () => {
    // The exact string exists once; a trimmed variant also exists once. Exact
    // must be preferred, and mode must say exact.
    const hay = "  target;\n\ttarget;\n";
    const r = locateForEdit(hay, "  target;");
    expect(r.mode).toBe("exact");
    expect(r.index).toBe(0);
  });

  it("does not corrupt the surrounding bytes", () => {
    const hay = "AAA\n  MIDDLE  \nZZZ\n";
    const r = locateForEdit(hay, "MIDDLE");
    expect(r.count).toBe(1);
    const out = hay.slice(0, r.index) + "NEW" + hay.slice(r.index + r.length);
    expect(out).toBe("AAA\n  NEW  \nZZZ\n");
  });

  it("handles an empty needle without matching", () => {
    expect(locateForEdit("abc", "").count).toBe(0);
  });

  it("handles a single-line file", () => {
    const r = locateForEdit("only line", "only line");
    expect(r.count).toBe(1);
    expect(r.mode).toBe("exact");
  });

  it("handles a needle at the very end without a trailing newline", () => {
    const hay = "head\ntail";
    const r = locateForEdit(hay, "tail");
    expect(r.count).toBe(1);
    expect(r.index).toBe(5);
  });
});

describe("REGRESSION: in-line fuzzy match must not swallow the line (ADR 0031)", () => {
  it("keeps neighbouring code when only the trailing space differs", () => {
    // The model sent a trailing space the file does not have, so exact match
    // failed and Level 1 hit. The old span started at COLUMN 0, so applying the
    // edit deleted `const a = 1;` along with the target.
    const hay = "const a = 1; const b = 2;\n";
    const r = locateForEdit(hay, "const b = 2;   ");
    expect(r.count).toBe(1);
    expect(hay.slice(r.index, r.index + r.length)).toBe("const b = 2;");
    const out =
      hay.slice(0, r.index) + "const b = 3;" + hay.slice(r.index + r.length);
    expect(out).toBe("const a = 1; const b = 3;\n");
  });

  it("keeps the line when the indent differs but the match is mid-line", () => {
    const hay = "  x = 1; y = 2;\n";
    const r = locateForEdit(hay, "y = 2;");
    expect(r.count).toBe(1);
    const out =
      hay.slice(0, r.index) + "y = 9;" + hay.slice(r.index + r.length);
    expect(out).toContain("x = 1;");
    expect(out).toContain("y = 9;");
  });

  it("still replaces a whole line block correctly", () => {
    // Exact fails (the needle carries trailing spaces the file lacks), so this
    // exercises the fuzzy path on a needle spanning the WHOLE line -> widening
    // to the line bounds is the correct behaviour here.
    const hay = "head\n  target line\ntail\n";
    const r = locateForEdit(hay, "  target line   ");
    expect(r.mode).not.toBe("exact");
    const out = hay.slice(0, r.index) + "NEW" + hay.slice(r.index + r.length);
    expect(out).toBe("head\nNEW\ntail\n");
  });

  it("refuses when the column cannot be determined safely", () => {
    // Leading whitespace was normalised away, so the true column is unknowable.
    const hay = "    deep = 1;\n";
    const r = locateForEdit(hay, "deep = 1;");
    // Either an exact-ish in-line splice or a refusal; never a whole-line wipe
    // that loses content outside the needle.
    if (r.count === 1) {
      const out =
        hay.slice(0, r.index) + "deep = 2;" + hay.slice(r.index + r.length);
      expect(out.trim()).toBe("deep = 2;");
    }
  });

  it("REGRESSION: multi-line fuzzy match refuses when last line is only partially matched", () => {
    // Needle has trailing spaces on line 1 so exact match fails and fuzzy triggers.
    // Line 2 in file has subsequent code `extra = 1;`.
    // Needle only contains `line 2;` without `extra = 1;`.
    // Must NOT widen to whole last line and swallow `extra = 1;`.
    const hay = "line 1\nline 2; extra = 1;\n";
    const needle = "line 1  \nline 2;";
    const r = locateForEdit(hay, needle);
    expect(r.count).toBe(0);
  });

  it("formatEditSnippet renders line numbers and bounded context around modified region", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const text = lines.join("\n");
    // Modify line 15
    const idx = text.indexOf("line 15");
    const snippet = formatEditSnippet(text, idx, "line 15".length, 3);
    expect(snippet).toContain("--- 修改后局部上下文");
    expect(snippet).toContain("15 | line 15");
    expect(snippet).toContain("12 | line 12");
    expect(snippet).toContain("18 | line 18");
    // Outside padding should be excluded
    expect(snippet).not.toContain("10 | line 10");
  });
});
