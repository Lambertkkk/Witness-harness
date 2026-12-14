import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "./diff";

describe("parseUnifiedDiff", () => {
  it("counts lines whose content looks like a file header", () => {
    // Regression: FILE_HEADER_RE used to fire inside hunks, so a
    // deleted line "-- comment" (raw "--- comment") was swallowed
    // as a header — deletions under-counted and every later line
    // number (used for annotations) shifted.
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -10,3 +10,2 @@",
      " const x = 1;",
      "--- a deleted horizontal rule",
      "-const y = 2;",
      "+++plus line",
      " const z = 3;",
      "",
    ].join("\n");
    const parsed = parseUnifiedDiff(patch);
    expect(parsed.deletions).toBe(2);
    expect(parsed.additions).toBe(1);
    const hunk = parsed.hunks[0]!;
    const delLines = hunk.lines.filter((l) => l.kind === "del");
    expect(delLines.map((l) => l.oldNo)).toEqual([11, 12]);
    expect(delLines[0]!.text).toBe("-- a deleted horizontal rule");
    const addLine = hunk.lines.find((l) => l.kind === "add");
    expect(addLine?.text).toBe("++plus line");
    const last = hunk.lines.at(-1)!;
    expect(last.oldNo).toBe(13);
  });

  it("handles multi-file patches", () => {
    const patch = [
      "diff --git a/one.ts b/one.ts",
      "--- a/one.ts",
      "+++ b/one.ts",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
      "diff --git a/two.ts b/two.ts",
      "--- a/two.ts",
      "+++ b/two.ts",
      "@@ -5,1 +5,1 @@",
      "-gone",
      "+here",
      "",
    ].join("\n");
    const parsed = parseUnifiedDiff(patch);
    expect(parsed.hunks.length).toBe(2);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(2);
    expect(parsed.hunks[1]!.lines[0]!.oldNo).toBe(5);
  });

  it("separates multi-file patches that only use ---/+++ headers", () => {
    const patch = [
      "--- a/one.ts",
      "+++ b/one.ts",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
      "--- a/two.ts",
      "+++ b/two.ts",
      "@@ -5,1 +5,1 @@",
      "-gone",
      "+here",
      "",
    ].join("\n");
    const parsed = parseUnifiedDiff(patch);
    expect(parsed.hunks.length).toBe(2);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(2);
    expect(parsed.hunks[1]!.lines[0]!.oldNo).toBe(5);
    expect(parsed.hunks[1]!.lines[0]!.text).toBe("gone");
  });

  it("parses combined (merge) diffs instead of dropping them", () => {
    const patch = [
      "diff --cc src/x.ts",
      "index 111,222..333",
      "@@@ -1,3 -1,3 +1,4 @@@",
      "  common",
      "- removed-by-one",
      "++added-by-merge",
      "  tail",
      "",
    ].join("\n");
    const parsed = parseUnifiedDiff(patch);
    expect(parsed.hunks.length).toBe(1);
    expect(parsed.additions).toBe(1);
    expect(parsed.deletions).toBe(1);
    const kinds = parsed.hunks[0]!.lines.map((l) => l.kind);
    expect(kinds).toEqual(["context", "del", "add", "context"]);
    expect(parsed.hunks[0]!.lines[2]!.text).toBe("added-by-merge");
  });
});
