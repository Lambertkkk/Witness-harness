import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listWorkspaceFiles,
  searchSessionContents,
  searchWorkspaceFiles,
} from "../src/server/file-search.js";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "witness-file-search-"));
  mkdirSync(join(dir, "src", "components"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "src", "alpha.ts"), "");
  writeFileSync(join(dir, "src", "beta.ts"), "");
  writeFileSync(join(dir, "src", "components", "alpha-view.ts"), "");
  writeFileSync(join(dir, "node_modules", "x", "alpha.js"), "");
  writeFileSync(join(dir, ".git", "alpha.txt"), "");
  writeFileSync(join(dir, "README.md"), "");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("searchWorkspaceFiles", () => {
  it("matches by path and ranks basename hits first", () => {
    const hits = searchWorkspaceFiles(dir, "alpha");
    expect(hits[0].path).toBe("src/alpha.ts");
    expect(hits.map((h) => h.path)).toContain("src/components/alpha-view.ts");
  });

  it("never descends into ignored or hidden directories", () => {
    const hits = searchWorkspaceFiles(dir, "alpha");
    expect(hits.some((h) => h.path.includes("node_modules"))).toBe(false);
    expect(hits.some((h) => h.path.startsWith(".git"))).toBe(false);
  });

  it("reports folders with kind=folder", () => {
    const hits = searchWorkspaceFiles(dir, "comp");
    expect(hits[0]).toMatchObject({ path: "src/components", kind: "folder" });
  });

  it("empty query returns shallow entries first, capped by limit", () => {
    const hits = searchWorkspaceFiles(dir, "", 2);
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.path)).toContain("README.md");
  });

  it("missing root yields no hits", () => {
    expect(searchWorkspaceFiles(join(dir, "nope"), "x")).toEqual([]);
  });
});

describe("listWorkspaceFiles", () => {
  it("lists files sorted, skipping ignored and hidden dirs", () => {
    const files = listWorkspaceFiles(dir);
    expect(files).toContain("src/alpha.ts");
    expect(files).toContain("README.md");
    expect(files.some((f) => f.includes("node_modules"))).toBe(false);
    expect(files.some((f) => f.startsWith(".git"))).toBe(false);
    expect([...files]).toEqual([...files].sort());
  });
});

describe("searchSessionContents", () => {
  it("finds the first matching snippet per session file", () => {
    const file = join(dir, "s1.jsonl");
    writeFileSync(
      file,
      [
        JSON.stringify({ type: "thread/meta", sessionId: "s1", model: "m1" }),
        JSON.stringify({ type: "item/user", content: [{ type: "text", text: "hello findme world" }] }),
        JSON.stringify({ type: "item/assistant", content: "another findme here" }),
      ].join("\n") + "\n",
    );
    const hits = searchSessionContents(
      [{ id: "s1", file, model: "m1", title: "标题一" }],
      "FINDME",
      "/ws",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe("s1");
    expect(hits[0].snippet).toContain("findme");
    expect(searchSessionContents([{ id: "s1", file, model: "m1" }], "absent", "/ws")).toEqual(
      [],
    );
  });
});
