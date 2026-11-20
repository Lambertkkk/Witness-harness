/**
 * ADR 0029 — TS/JS symbol map.
 *
 * The point is to stop the model grepping blindly: one glance at the exported
 * symbol list should tell it which file owns a concept. These tests pin the
 * behaviours that make it useful (and the ones that keep it from being harmful:
 * a wrong or runaway map is worse than none).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSymbolMap,
  collectSymbols,
  extractExports,
} from "../src/core/symbols.js";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lh-sym-"));
});
afterEach(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* lock */
  }
});

function write(rel: string, content: string): string {
  const p = join(dir, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, content, "utf8");
  return p;
}

describe("extractExports (ADR 0029)", () => {
  it("finds exported functions, classes, consts, types and interfaces", async () => {
    const p = write(
      "a.ts",
      [
        "export function alpha() {}",
        "export async function beta() {}",
        "export abstract class Gamma {}",
        "export const DELTA = 1;",
        "export interface Epsilon {}",
        "export type Zeta = string;",
        "export enum Eta { A }",
      ].join("\n"),
    );
    const names = await extractExports(p);
    for (const n of [
      "alpha",
      "beta",
      "Gamma",
      "DELTA",
      "Epsilon",
      "Zeta",
      "Eta",
    ]) {
      expect(names, n).toContain(n);
    }
  });

  it("finds named re-export lists, preferring the public alias", async () => {
    // ADR 0031: `two as three` is imported externally as `three`; reporting
    // `two` handed the model a name nothing can actually import.
    const p = write("b.ts", "export { one, two as three };");
    const names = await extractExports(p);
    expect(names).toContain("one");
    expect(names).toContain("three");
    expect(names).not.toContain("two");
  });

  it("ignores non-exported declarations", async () => {
    const p = write("c.ts", "function hidden() {}\nconst alsoHidden = 1;");
    expect(await extractExports(p)).toEqual([]);
  });

  it("ignores indented (nested) declarations", async () => {
    // Anchored to line start, so a method inside a class is not a top-level
    // export and must not pollute the map.
    const p = write(
      "d.ts",
      "export class Outer {\n  function notReal() {}\n}\n",
    );
    const names = await extractExports(p);
    expect(names).toContain("Outer");
    expect(names).not.toContain("notReal");
  });

  it("returns [] for a missing file instead of throwing", async () => {
    expect(await extractExports(join(dir, "nope.ts"))).toEqual([]);
  });

  it("skips very large generated files", async () => {
    const p = write("big.ts", "export const A = 1;\n" + "x".repeat(500_000));
    expect(await extractExports(p)).toEqual([]);
  });
});

describe("buildSymbolMap (ADR 0029)", () => {
  it("maps paths to their exported symbols", async () => {
    write("src/core/loop.ts", "export function runLoop() {}\n");
    write("src/ui/paint.ts", "export function paintFrame() {}\n");
    const map = await buildSymbolMap(dir);
    expect(map).toContain("src/core/loop.ts");
    expect(map).toContain("runLoop");
    expect(map).toContain("paintFrame");
  });

  it("uses forward slashes on every platform", async () => {
    write("nested/deep/file.ts", "export const X = 1;");
    const map = await buildSymbolMap(dir);
    expect(map).toContain("nested/deep/file.ts");
    expect(map).not.toContain("nested\\deep");
  });

  it("skips node_modules, dist and dot-directories", async () => {
    write("node_modules/pkg/index.ts", "export const NOPE = 1;");
    write("dist/out.ts", "export const NOPE2 = 1;");
    write(".cache/c.ts", "export const NOPE3 = 1;");
    write("real.ts", "export const YES = 1;");
    const map = await buildSymbolMap(dir);
    expect(map).toContain("YES");
    expect(map).not.toContain("NOPE");
    expect(map).not.toContain("NOPE2");
    expect(map).not.toContain("NOPE3");
  });

  it("returns an empty string when there is nothing to map", async () => {
    write("readme.md", "# docs only");
    expect(await buildSymbolMap(dir)).toBe("");
  });

  it("respects the character cap and truncates on a line boundary", async () => {
    for (let i = 0; i < 60; i++) {
      write(`f${i}.ts`, `export const Sym${i} = 1;`);
    }
    const map = await buildSymbolMap(dir, { maxChars: 400 });
    expect(map.length).toBeLessThan(500);
    expect(map).toContain("已截断");
    // Never cut mid-line: every line is either a complete entry or the note.
    for (const line of map.split("\n")) {
      expect(line.startsWith("- ")).toBe(true);
    }
  });

  it("respects the file cap", async () => {
    for (let i = 0; i < 30; i++) {
      write(`g${i}.ts`, `export const G${i} = 1;`);
    }
    const entries = await collectSymbols(dir, { maxFiles: 5 });
    expect(entries.length).toBeLessThanOrEqual(5);
  });

  it("lists files with more exports first", async () => {
    write("many.ts", "export const A=1;\nexport const B=2;\nexport const C=3;");
    write("one.ts", "export const Z=1;");
    const entries = await collectSymbols(dir);
    expect(entries[0]!.path).toBe("many.ts");
  });
});

describe("symbol map in the system prompt (ADR 0029)", () => {
  it("injects the map when cfg.symbolMap is set", async () => {
    const { buildSystemPrompt } = await import("../src/core/prompt.js");
    const { loadConfig } = await import("../src/core/config.js");
    const cfg = loadConfig({
      cwd: dir,
      workspaceRoot: dir,
      apiKey: "sk-test",
      symbolMap: "- src/core/loop.ts: runLoop",
    } as never);
    // loadConfig only copies known fields; set it directly like cli.ts does.
    cfg.symbolMap = "- src/core/loop.ts: runLoop";
    const prompt = buildSystemPrompt(cfg, []);
    expect(prompt).toContain("代码结构索引");
    expect(prompt).toContain("src/core/loop.ts: runLoop");
  });

  it("omits the section entirely when there is no map", async () => {
    const { buildSystemPrompt } = await import("../src/core/prompt.js");
    const { loadConfig } = await import("../src/core/config.js");
    const cfg = loadConfig({
      cwd: dir,
      workspaceRoot: dir,
      apiKey: "sk-test",
    } as never);
    const prompt = buildSystemPrompt(cfg, []);
    expect(prompt).not.toContain("代码结构索引");
  });
});
