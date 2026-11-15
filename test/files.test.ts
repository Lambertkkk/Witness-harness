import { describe, it, expect } from "vitest";
import {
  purposeFor,
  fileBlock,
  MAX_FILE_BYTES,
  detectAttachment,
} from "../src/core/files.js";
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
