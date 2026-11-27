import { describe, it, expect } from "vitest";
import {
  purposeFor,
  fileBlock,
  MAX_FILE_BYTES,
  detectAttachment,
} from "../src/core/files.js";
import { globToRegex, formatEditSnippet } from "../src/tools/filesystem.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("File purpose selection (ADR 0017)", () => {
  it("plain text / code / tables use the FREE user_data purpose", () => {
    for (const f of [
      "a.md",
      "b.txt",
      "c.csv",
      "d.json",
      "e.ts",
      "f.py",
      "g.xlsx",
      "h.epub",
    ]) {
      expect(purposeFor(f)).toBe("user_data");
    }
  });

  it("PDF / Office / images need text_recognition (billed)", () => {
    for (const f of ["a.pdf", "b.docx", "c.pptx", "d.png", "e.jpg"]) {
      expect(purposeFor(f)).toBe("text_recognition");
    }
  });

  it("is case-insensitive on the extension", () => {
    expect(purposeFor("README.MD")).toBe("user_data");
    expect(purposeFor("REPORT.PDF")).toBe("text_recognition");
  });
});

describe("File content block (ADR 0017)", () => {
  it("uses the live-verified Chat Completions shape", () => {
    // Docs only document Messages API; the Chat Completions shape was probed
    // live: { type:"file", file_id }. `type:"document"` is rejected (422).
    const block = fileBlock({
      id: "file-api-abc",
      filename: "x.md",
      bytes: 1,
      purpose: "user_data",
    });
    expect(block).toEqual({ type: "file", file_id: "file-api-abc" });
  });

  it("declares a 100MB cap", () => {
    expect(MAX_FILE_BYTES).toBe(100 * 1024 * 1024);
  });
});

describe("Drag-and-drop attachment detection (ADR 0017)", () => {
  it("recognizes an existing file path", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-att-"));
    try {
      const f = join(dir, "note.md");
      writeFileSync(f, "x");
      expect(detectAttachment(f)).toEqual({ kind: "file", ref: f });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("REGRESSION: strips the quotes a terminal adds on drag-and-drop", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-att-"));
    try {
      const f = join(dir, "n.md");
      writeFileSync(f, "x");
      // Windows Terminal pastes the path wrapped in quotes.
      expect(detectAttachment(`"${f}"`)).toEqual({ kind: "file", ref: f });
      expect(detectAttachment(`'${f}'`)).toEqual({ kind: "file", ref: f });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("recognizes a pasted URL", () => {
    expect(detectAttachment("https://example.com/a.pdf")).toEqual({
      kind: "url",
      ref: "https://example.com/a.pdf",
    });
  });

  it("does NOT treat normal prompts as attachments", () => {
    expect(detectAttachment("帮我重构这个函数")).toBeNull();
    expect(detectAttachment("/model longcat")).toBeNull();
    expect(detectAttachment("/no/such/file/here.md")).toBeNull();
    expect(detectAttachment("")).toBeNull();
  });
});

describe("globToRegex character class support", () => {
  it("matches character classes like [ab] and [0-9]", () => {
    const r1 = globToRegex("file[0-9].ts");
    expect(r1.test("file1.ts")).toBe(true);
    expect(r1.test("file9.ts")).toBe(true);
    expect(r1.test("filea.ts")).toBe(false);

    const r2 = globToRegex("src/[ab].js");
    expect(r2.test("src/a.js")).toBe(true);
    expect(r2.test("src/b.js")).toBe(true);
    expect(r2.test("src/c.js")).toBe(false);
  });

  it("matches negated character classes like [!ab] and [^ab]", () => {
    const r1 = globToRegex("[!ab].ts");
    expect(r1.test("c.ts")).toBe(true);
    expect(r1.test("a.ts")).toBe(false);
    expect(r1.test("b.ts")).toBe(false);

    const r2 = globToRegex("[^0-9].ts");
    expect(r2.test("x.ts")).toBe(true);
    expect(r2.test("1.ts")).toBe(false);
  });

  it("handles unclosed brackets safely as literal brackets", () => {
    const r = globToRegex("test[abc");
    expect(r.test("test[abc")).toBe(true);
    expect(r.test("testa")).toBe(false);
  });

  it("preserves wildcards and path separators alongside character classes", () => {
    const r = globToRegex("src/**/[a-z]*.ts");
    expect(r.test("src/foo/bar/app.ts")).toBe(true);
    expect(r.test("src/foo/bar/123.ts")).toBe(false);
  });

  it("supports zero-directory matching for ** (e.g. src/**/x.ts matches src/x.ts)", () => {
    const r1 = globToRegex("src/**/x.ts");
    expect(r1.test("src/x.ts")).toBe(true);
    expect(r1.test("src/foo/x.ts")).toBe(true);
    expect(r1.test("src/a/b/x.ts")).toBe(true);
    expect(r1.test("other/x.ts")).toBe(false);

    const r2 = globToRegex("**/x.ts");
    expect(r2.test("x.ts")).toBe(true);
    expect(r2.test("src/x.ts")).toBe(true);
    expect(r2.test("a/b/x.ts")).toBe(true);

    const r3 = globToRegex("src/**");
    expect(r3.test("src")).toBe(true);
    expect(r3.test("src/a.ts")).toBe(true);
    expect(r3.test("src/a/b/c")).toBe(true);
    expect(r3.test("other")).toBe(false);
  });

  it("matches character classes containing literal ] when placed at the start", () => {
    const r1 = globToRegex("[]a].ts");
    expect(r1.test("].ts")).toBe(true);
    expect(r1.test("a.ts")).toBe(true);
    expect(r1.test("b.ts")).toBe(false);

    const r2 = globToRegex("[!]].ts");
    expect(r2.test("a.ts")).toBe(true);
    expect(r2.test("].ts")).toBe(false);

    const r3 = globToRegex("[].ts");
    expect(r3.test("[].ts")).toBe(true);
    expect(r3.test("a.ts")).toBe(false);
  });
});

describe("formatEditSnippet (ADR 0034)", () => {
  const sample = [
    "line 1",
    "line 2",
    "line 3",
    "line 4",
    "line 5",
    "line 6",
    "line 7",
    "line 8",
    "line 9",
    "line 10",
  ].join("\n");

  it("formats snippet around an edit in the middle of a file", () => {
    // Edit around line 5 (index ~28)
    const idx = sample.indexOf("line 5");
    const snippet = formatEditSnippet(sample, idx, 6, 2);
    expect(snippet).toContain("3–7 行");
    expect(snippet).toContain("5 | line 5");
  });

  it("formats snippet around an append at the end of a file (spliceIndex === text.length)", () => {
    const snippet = formatEditSnippet(sample, sample.length, 10, 2);
    expect(snippet).toContain("8–10 行");
    expect(snippet).toContain("10 | line 10");
  });
});
