/**
 * ADR 0029 — a cheap symbol map for TS/JS workspaces.
 *
 * The biggest capability gap versus Aider/Claude Code was that the model had to
 * guess search terms: without any structural view of the repo it greps blindly,
 * misses, and greps again. Aider's "repo map" (Tree-sitter AST + PageRank,
 * ~1k tokens in the system prompt) is what makes its first edit land.
 *
 * This is the cheap version: the TypeScript compiler API is already a
 * dependency, so for TS/JS/TSX projects we can extract exported top-level
 * symbols and emit a compact map. No native deps, no WASM, no build step.
 *
 * Deliberately NOT a full AST dump: only EXPORTED top-level declarations, one
 * line per file, capped hard so it never eats the context budget it is meant to
 * save.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** Extensions we can parse. */
const EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

const EXCLUDE_DIRS = new Set([
  "node_modules",
  ".git",
  ".harness",
  "dist",
  "build",
  "coverage",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "vendor",
  "__pycache__",
  // A workspace rooted at a home/profile dir must not walk OS trees.
  "AppData",
  "Library",
  "Program Files",
  "Program Files (x86)",
  "Windows",
  "System Volume Information",
  "$Recycle.Bin",
]);

export type SymbolMapOptions = {
  /** Hard cap on emitted characters. */
  maxChars?: number;
  /** Hard cap on files scanned. */
  maxFiles?: number;
  /** Hard cap on directories visited (bounds pathological roots). */
  maxDirs?: number;
};

export type SymbolEntry = { path: string; symbols: string[] };

/**
 * Scan `root` and build a compact symbol map.
 * Returns "" when the workspace has no TS/JS files or nothing exported.
 */
export async function buildSymbolMap(
  root: string,
  opts: SymbolMapOptions = {},
): Promise<string> {
  const entries = await collectSymbols(root, opts);
  if (!entries.length) return "";

  const lines = entries.map((e) => `- ${e.path}: ${e.symbols.join(", ")}`);
  const body = lines.join("\n");
  const maxChars = opts.maxChars ?? 3000;
  if (body.length <= maxChars) return body;
  // Truncate on a line boundary so the map never ends mid-identifier.
  const cut = body.lastIndexOf("\n", maxChars);
  return `${body.slice(0, cut > 0 ? cut : maxChars)}\n- …（符号较多，已截断）`;
}

/** Collect per-file exported symbol names. */
export async function collectSymbols(
  root: string,
  opts: SymbolMapOptions = {},
): Promise<SymbolEntry[]> {
  const files = await listSourceFiles(root, opts.maxFiles ?? 400, opts.maxDirs ?? 1500);
  const out: SymbolEntry[] = [];
  for (const abs of files) {
    const symbols = await extractExports(abs);
    if (!symbols.length) continue;
    out.push({
      path: relative(root, abs).split(sep).join("/"),
      symbols,
    });
  }
  // Files with more exports are more likely to be the interesting ones.
  out.sort((a, b) => b.symbols.length - a.symbols.length);
  return out;
}

/** Depth-first walk collecting source files, skipping build/vendor dirs. */
async function listSourceFiles(
  root: string,
  maxFiles: number,
  maxDirs: number,
): Promise<string[]> {
  const out: string[] = [];
  let visitedDirs = 0;
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= maxFiles || visitedDirs++ >= maxDirs) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) return;
      if (e.isDirectory()) {
        if (EXCLUDE_DIRS.has(e.name) || e.name.startsWith(".")) continue;
        await walk(join(dir, e.name));
      } else if (e.isFile() && EXTS.some((x) => e.name.endsWith(x))) {
        out.push(join(dir, e.name));
      }
    }
  };
  await walk(root);
  return out;
}

/**
 * Extract exported top-level symbol names from one file.
 *
 * Regex-based on purpose: we only need NAMES, and a real parse of every file in
 * a large repo costs far more than the map is worth. Patterns are anchored to
 * line starts so commented-out or string-embedded matches do not sneak in.
 */
export async function extractExports(file: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  if (text.length > 400_000) return []; // generated/single-line bundles

  const names = new Set<string>();
  const add = (n: string | undefined): void => {
    if (n && n.length < 60 && /^[A-Za-z_$][\w$]*$/.test(n)) names.add(n);
  };

  const patterns: RegExp[] = [
    // export function foo / export async function foo
    /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
    // ADR 0031: `export default function Foo` / `export default class Foo`.
    // The other patterns need `function`/`class` right after `export` (or
    // `async`), so `default` broke the match and those names were lost entirely
    // — including every default-exported component.
    /^export\s+default\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm,
    /^export\s+default\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm,
    // export class Foo / export abstract class Foo
    /^export\s+(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm,
    // export const/let/var foo
    /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
    // export interface Foo / export type Foo / export enum Foo
    /^export\s+(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm,
    // export { a, b as c }
    /^export\s*\{([^}]*)\}/gm,
  ];
  const LIST = patterns.length - 1;

  for (const [i, re] of patterns.entries()) {
    for (const m of text.matchAll(re)) {
      if (i === LIST) {
        // Named re-export list. ADR 0031:
        //  - `export { type User }` must yield `User`, not the literal `type`
        //    (it failed the identifier check and the type vanished).
        //  - `export { local as publicApi }` is imported externally as
        //    `publicApi`; the alias is the useful name, not the local one.
        for (const part of (m[1] ?? "").split(",")) {
          const entry = part.trim();
          if (!entry) continue;
          const noType = entry.replace(/^type\s+/, "").trim();
          const asMatch = /\s+as\s+([A-Za-z_$][\w$]*)$/.exec(noType);
          if (asMatch) add(asMatch[1]);
          else add(noType.split(/\s+/)[0]);
        }
      } else {
        add(m[1]);
      }
    }
  }

  // A bare `export default <expression>` is not nameable, so nothing to add.
  return [...names];
}
