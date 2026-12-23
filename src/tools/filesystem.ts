import {
  readFileSync,
  writeFileSync,
  readdirSync,
  statSync,
  existsSync,
  openSync,
  readSync,
  closeSync,
  createReadStream,
  renameSync,
  unlinkSync,
} from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join, relative, sep } from "node:path";
import { z, toJSONSchema } from "../core/zod.js";
import type {
  Config,
  ToolDef,
  ToolContext,
  ToolResult,
} from "../core/types.js";
import {
  finalizeResult,
  capResults,
  ensureParentDir,
  describeStat,
  isSensitiveFilePath,
} from "./helpers.js";
import { withFileLock } from "../core/pathlock.js";

const readFileSchema = z.object({
  path: z.string().describe("文件路径（绝对或相对工作区）"),
  offset: z.number().int().min(1).optional().describe("起始行（1-based）"),
  limit: z.number().int().min(1).optional().describe("最多读取行数，默认 2000"),
});

const writeFileSchema = z.object({
  path: z.string().describe("目标文件路径"),
  content: z.string().describe("完整文件内容"),
});

const editFileSchema = z.object({
  path: z.string().describe("目标文件路径"),
  old_string: z.string().describe("要替换的原文（必须精确且唯一）"),
  new_string: z.string().describe("替换后的新文本"),
});

/**
 * Approximate line-diff stats for the "+N −M" UI affordance: multiset
 * intersection of old/new lines (moved lines count as both). Capped
 * input size — beyond it, no stats (undefined) rather than a slow diff.
 */
export function lineDiffStats(
  oldText: string,
  newText: string,
): { linesAdded: number; linesRemoved: number } | undefined {
  const CAP = 2_000_000;
  if (oldText.length > CAP || newText.length > CAP) return undefined;
  const split = (t: string) => (t.length === 0 ? [] : t.split(/\r?\n/));
  const oldLines = split(oldText);
  const newLines = split(newText);
  const counts = new Map<string, number>();
  for (const l of oldLines) counts.set(l, (counts.get(l) ?? 0) + 1);
  let common = 0;
  for (const l of newLines) {
    const c = counts.get(l) ?? 0;
    if (c > 0) {
      common++;
      counts.set(l, c - 1);
    }
  }
  return { linesAdded: newLines.length - common, linesRemoved: oldLines.length - common };
}

const globSchema = z.object({
  pattern: z.string().describe('glob 模式，例如 "src/**/*.ts"'),
  path: z.string().optional().describe("搜索根目录，默认工作区"),
});

const grepSchema = z.object({
  pattern: z.string().describe("正则表达式"),
  path: z.string().optional().describe("搜索根目录，默认工作区"),
  include: z.string().optional().describe('文件名过滤，例如 "*.ts"'),
});

const listDirSchema = z.object({
  path: z.string().optional().describe("目录路径，默认工作区"),
});

/** Minimal glob -> regex, supporting **, *, ?, and character classes [abc] / [!abc] / []a] / [!]]. */
export function globToRegex(pattern: string): RegExp {
  let out = "^";
  let inClass = false;

  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (inClass) {
      if (c === "]") {
        out += "]";
        inClass = false;
      } else if (c === "\\" && i + 1 < pattern.length) {
        out += "\\" + pattern[++i];
      } else {
        out += c;
      }
      continue;
    }

    if (i === 0 && pattern.startsWith("**/")) {
      out += "(?:.*[/\\\\])?";
      i += 2;
      continue;
    }
    if (c === "/" && pattern.slice(i, i + 4) === "/**/") {
      out += "[/\\\\](?:.*[/\\\\])?";
      i += 3;
      continue;
    }
    if (c === "/" && i + 3 === pattern.length && pattern.slice(i) === "/**") {
      out += "(?:[/\\\\].*)?";
      i += 2;
      continue;
    }

    if (c === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i++;
      } else out += "[^/\\\\]*";
    } else if (c === "?") out += "[^/\\\\]";
    else if (c === ".") out += "\\.";
    else if (c === "/") out += "[/\\\\]";
    else if (c === "[") {
      let nextIdx = i + 1;
      let negated = false;
      if (pattern[nextIdx] === "!" || pattern[nextIdx] === "^") {
        negated = true;
        nextIdx++;
      }
      let searchStart = nextIdx;
      if (pattern[searchStart] === "]") {
        searchStart++;
      }
      const closing = pattern.indexOf("]", searchStart);
      if (closing !== -1) {
        inClass = true;
        out += "[";
        if (negated) {
          out += "^";
        }
        if (pattern[nextIdx] === "]") {
          out += "\\]";
          i = nextIdx;
        } else {
          i = nextIdx - 1;
        }
      } else {
        out += "\\[";
      }
    } else {
      out += c.replace(/[+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(out + "$");
}

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".harness",
  "coverage",
  ".pnpm",
]);

/** Refuse to text-read files above this size; require offset/limit instead. */
const MAX_TEXT_READ_BYTES = 5 * 1024 * 1024; // 5MB

/**
 * Sniff the first 512 bytes for binary markers. Reading a compiled artifact,
 * image or .node/.wasm blob as utf8 would allocate a huge string, fill the
 * model's context with mojibake and can thrash memory — so bail out early.
 * A NUL byte is the classic binary tell; also treat a high ratio of control
 * characters as binary.
 */
/** Atomic write via same-directory temp file + rename. */
export function writeFileAtomic(file: string, content: string): void {
  ensureParentDir(file);
  const tmp = join(
    dirname(file),
    `.witness-tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  try {
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* temp may not exist */
    }
    throw e;
  }
}

export function sniffBinary(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(512);
    const n = readSync(fd, buf, 0, 512, 0);
    if (n <= 0) return false;
    const head = buf.subarray(0, n);
    if (head.includes(0)) return true; // NUL byte => binary
    let ctrl = 0;
    for (const b of head) {
      // Allow tab/LF/CR/FF; count other C0 controls as suspicious.
      if (b < 0x09 || (b > 0x0d && b < 0x20)) ctrl++;
    }
    return ctrl / n > 0.1;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function walk(
  root: string,
  cfg: Config,
  out: string[] = [],
  depth = 0,
): string[] {
  if (depth > 20) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (IGNORE_DIRS.has(e.name)) continue;
    // Never follow symlinks: a link inside the workspace can point
    // anywhere on disk, and grep/glob must stay inside the root the
    // caller confined. (Dirent.isDirectory() is false for links, but
    // link FILES were previously pushed and read through.)
    if (e.isSymbolicLink()) continue;
    const full = join(root, e.name);
    if (e.isDirectory()) walk(full, cfg, out, depth + 1);
    else if (!isSensitiveFilePath(full)) out.push(full);
  }
  return out;
}

/**
 * Locate `needle` in `haystack` for edit_file (ADR 0029).
 *
 * A model's `old_string` routinely differs from the file by invisible detail —
 * a trailing space, CRLF vs LF, or a shifted indent. Failing outright costs a
 * whole re-read round trip, so degrade through three normalisations. Every
 * level must match EXACTLY ONCE; ambiguity is reported, never guessed, because
 * silently editing the wrong occurrence is far worse than asking again.
 *
 * Returns the index/length to splice in the ORIGINAL text, so the untouched
 * surrounding bytes (and the file's real line endings) survive verbatim.
 */
export function locateForEdit(
  haystack: string,
  needle: string,
): { count: number; index: number; length: number; mode: string } {
  const exact = countOccurrences(haystack, needle);
  if (exact.count === 1) return { ...exact, mode: "exact" };
  if (exact.count > 1) return { ...exact, mode: "exact" };

  // Level 1: ignore trailing spaces/tabs on each line. Deliberately NOT \r, so
  // CRLF differences remain a separate level (trimEnd would swallow them).
  const l1 = normalizeLines(haystack, (l) => l.replace(/[ \t]+$/, ""));
  const n1 = normalizeLines(needle, (l) => l.replace(/[ \t]+$/, ""));
  const r1 = matchNormalized(haystack, l1, n1);
  if (r1) return { ...r1, mode: "行尾空白" };

  // Level 2: also ignore CRLF vs LF.
  const l2 = normalizeLines(haystack, (l) =>
    l.replace(/[ \t]+$/, "").replace(/\r$/, ""),
  );
  const n2 = normalizeLines(needle, (l) =>
    l.replace(/[ \t]+$/, "").replace(/\r$/, ""),
  );
  const r2 = matchNormalized(haystack, l2, n2);
  if (r2) return { ...r2, mode: "换行符" };

  // Level 3: also ignore leading indentation.
  const l3 = normalizeLines(haystack, (l) => l.trim());
  const n3 = normalizeLines(needle, (l) => l.trim());
  const r3 = matchNormalized(haystack, l3, n3);
  if (r3) return { ...r3, mode: "缩进" };

  return { count: 0, index: 0, length: 0, mode: "none" };
}

/** Non-overlapping occurrence count, plus the first index. */
function countOccurrences(
  haystack: string,
  needle: string,
): { count: number; index: number; length: number } {
  if (!needle) return { count: 0, index: 0, length: 0 };
  let count = 0;
  let first = -1;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    if (first < 0) first = idx;
    count++;
    idx += needle.length;
  }
  return { count, index: first, length: needle.length };
}

/**
 * Normalise per line while keeping a map from each normalised line back to its
 * original character span, so a match can be spliced into the real text.
 *
 * `contentEnd` excludes a trailing \r, so a span that ends on the last line
 * does not swallow the file's line terminator.
 */
function normalizeLines(
  text: string,
  fn: (line: string) => string,
): {
  text: string;
  spans: { start: number; end: number; contentEnd: number }[];
} {
  const lines: string[] = [];
  const spans: { start: number; end: number; contentEnd: number }[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === "\n") {
      const raw = text.slice(start, i);
      lines.push(fn(raw));
      const contentEnd = raw.endsWith("\r") ? i - 1 : i;
      spans.push({ start, end: i, contentEnd });
      start = i + 1;
    }
  }
  return { text: lines.join("\n"), spans };
}

/**
 * Find the normalised needle and translate it back to a span in the ORIGINAL
 * text. Returns undefined unless it matches exactly once.
 */
function matchNormalized(
  original: string,
  normalized: {
    text: string;
    spans: { start: number; end: number; contentEnd: number }[];
  },
  needleNorm: { text: string; spans: { start: number; end: number }[] },
): { count: number; index: number; length: number } | undefined {
  const needle = needleNorm.text;
  if (!needle) return undefined;

  const hits: number[] = [];
  let idx = 0;
  while ((idx = normalized.text.indexOf(needle, idx)) !== -1) {
    hits.push(idx);
    idx += needle.length;
    if (hits.length > 1) break; // ambiguous, no need to keep counting
  }
  if (hits.length !== 1) return undefined;

  const startChar = hits[0]!;
  const endChar = startChar + needle.length;

  // Walk the normalised lines once, recording where each starts.
  const lineStarts: number[] = [0];
  for (let i = 0; i < normalized.text.length; i++)
    if (normalized.text[i] === "\n") lineStarts.push(i + 1);

  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const firstLine = lineAt(startChar);
  const lastLine = lineAt(Math.max(startChar, endChar - 1));

  // ADR 0031: a match confined to ONE line keeps its in-line column. Widening it
  // to the line bounds silently deleted neighbouring code: for
  // `const a = 1; const b = 2;` a fuzzy match on `const b = 2;` produced a span
  // from column 0, so the edit dropped `const a = 1;`. Only a match that spans
  // an ENTIRE line (or several lines) may use the whole-line span.
  const normLineStart = lineStarts[firstLine]!;
  const normLineEnd =
    firstLine + 1 < lineStarts.length
      ? lineStarts[firstLine + 1]! - 1
      : normalized.text.length;
  const normLastLineEnd =
    lastLine + 1 < lineStarts.length
      ? lineStarts[lastLine + 1]! - 1
      : normalized.text.length;
  const isWholeFirstLine =
    startChar === normLineStart && endChar >= normLineEnd;
  const isWholeLastLine =
    lastLine === firstLine ? isWholeFirstLine : endChar >= normLastLineEnd;

  if (firstLine === lastLine && !isWholeFirstLine) {
    // In-line substring. Only safe when normalisation left the text BEFORE it
    // byte-identical, otherwise the real column is unknown and splicing would
    // corrupt the file — refuse instead of guessing.
    const span = normalized.spans[firstLine]!;
    const rawLine = original.slice(span.start, span.contentEnd);
    const colInNorm = startChar - normLineStart;
    const rawPrefix = rawLine.slice(0, colInNorm);
    const normPrefix = normalized.text.slice(normLineStart, startChar);
    if (rawPrefix !== normPrefix) return undefined;
    const len = Math.min(needle.length, rawLine.length - colInNorm);
    if (len <= 0) return undefined;
    return { count: 1, index: span.start + colInNorm, length: len };
  }
  if (!isWholeFirstLine || !isWholeLastLine) return undefined;

  const spanStart = normalized.spans[firstLine]!.start;
  // Use contentEnd so the file's own \r / \n terminator is not consumed.
  const spanEnd = normalized.spans[lastLine]!.contentEnd;
  return { count: 1, index: spanStart, length: spanEnd - spanStart };
}

/** Format a code snippet centered around the modified region (ADR 0034). */
export function formatEditSnippet(
  newText: string,
  spliceIndex: number,
  newLength: number,
  padding = 6,
): string {
  const lines = newText.split(/\r?\n/);
  if (!lines.length) return "";

  let startLine = lines.length - 1;
  let endLine = lines.length - 1;
  const endIndex = spliceIndex + Math.max(0, newLength - 1);

  let curr = 0;
  for (let i = 0; i < lines.length; i++) {
    const nextCurr = curr + lines[i]!.length + 1;
    if (spliceIndex < nextCurr) {
      startLine = i;
      break;
    }
    curr = nextCurr;
  }

  curr = 0;
  for (let i = 0; i < lines.length; i++) {
    const nextCurr = curr + lines[i]!.length + 1;
    if (endIndex < nextCurr) {
      endLine = i;
      break;
    }
    curr = nextCurr;
  }

  if (endLine < startLine) endLine = startLine;

  const from = Math.max(0, startLine - padding);
  const to = Math.min(lines.length - 1, endLine + padding);

  const numWidth = String(to + 1).length;
  const snippet: string[] = [];
  for (let i = from; i <= to; i++) {
    const num = String(i + 1).padStart(numWidth, " ");
    snippet.push(`${num} | ${lines[i]}`);
  }
  return `\n--- 修改后局部上下文 (${from + 1}–${to + 1} 行) ---\n` + snippet.join("\n");
}

function toRel(p: string, cfg: Config): string {
  const r = relative(cfg.workspaceRoot, p);
  return r || ".";
}

export function buildFilesystemTools(cfg: Config): ToolDef[] {
  const readFile: ToolDef = {
    name: "read_file",
    label: "读取文件",
    description:
      "读取文件内容，支持 offset/limit 分段读取。" +
      "优先用本工具而不是 bash cat：大文件会自动截断并给出继续读取的提示。" +
      "编辑文件前必须先 read_file。",
    parameters: toJSONSchema(readFileSchema),
    parallel: true,
    category: "read",
    execute(args: unknown, ctx: ToolContext): ToolResult | Promise<ToolResult> {
      const a = readFileSchema.parse(args);
      const file = ctx.resolvePath(a.path, { mustExist: true, readOnly: true });
      return withFileLock(file, false, "read", async () => {
        if (ctx.signal.aborted) return { content: "[运行已取消]", isError: true };

        // Binary / oversized guard (before any utf8 decode).
        if (sniffBinary(file)) {
          const size = statSync(file).size;
          return {
            content: `拒绝读取：${toRel(file, cfg)} 看起来是二进制文件（${size} 字节，含 NUL 或大量控制字符）。read_file 只处理文本。若确需分析，请用 bash 配合 xxd/strings。`,
            isError: true,
          };
        }
        const size = statSync(file).size;
        if (size > MAX_TEXT_READ_BYTES && a.offset === undefined) {
          return {
            content: `拒绝全量读取：${toRel(file, cfg)} 有 ${(size / 1024 / 1024).toFixed(1)}MB，超过 ${MAX_TEXT_READ_BYTES / 1024 / 1024}MB 上限。请用 offset/limit 分段读取，或先用 grep 定位目标行。`,
            isError: true,
          };
        }
        const offset = (a.offset ?? 1) - 1;
        const limit = a.limit ?? 2000;
        ctx.readTimestamps?.set(file, statSync(file).mtimeMs);
        if (size <= MAX_TEXT_READ_BYTES) {
          const all = readFileSync(file, "utf8").split(/\r?\n/);
          const slice = all.slice(offset, offset + limit);
          const header = `[文件 ${toRel(file, cfg)}，共 ${all.length} 行，显示 ${offset + 1}–${offset + slice.length} 行]\n`;
          return finalizeResult(header + slice.join("\n"), cfg, false, "read");
        }
        // Large file with an explicit window: stream lines and keep
        // only the window in memory instead of loading the whole file
        // (the previous path read it all even with offset/limit).
        const slice: string[] = [];
        let total = 0;
        const rl = createInterface({
          input: createReadStream(file, { encoding: "utf8" }),
          crlfDelay: Infinity,
        });
        for await (const line of rl) {
          if (total >= offset && slice.length < limit) slice.push(line);
          total++;
          if (ctx.signal.aborted) break;
        }
        if (ctx.signal.aborted) return { content: "[运行已取消]", isError: true };
        const header = `[文件 ${toRel(file, cfg)}，共 ${total} 行，显示 ${offset + 1}–${offset + slice.length} 行]\n`;
        return finalizeResult(header + slice.join("\n"), cfg, false, "read");
      }, ctx.signal);
    },
  };

  const writeFile: ToolDef = {
    name: "write_file",
    label: "写文件",
    description:
      "把完整内容写入文件（覆盖）。对已有文件必须先 read_file。" +
      "路径会被限制在工作区内。",
    parameters: toJSONSchema(writeFileSchema),
    parallel: true,
    category: "write",
    execute(args: unknown, ctx: ToolContext): ToolResult | Promise<ToolResult> {
      if (ctx.permissionMode === "read-only") {
        return {
          content: "权限拒绝：当前处于 read-only 模式，禁止修改文件。",
          isError: true,
        };
      }
      const a = writeFileSchema.parse(args);
      if (ctx.signal.aborted) return { content: "[运行已取消]", isError: true };
      const file = ctx.resolvePath(a.path);
      const relPath = toRel(file, cfg);
      // Audit M1: harness-internal runtime state (.harness/: sessions,
      // scripts, shadow git, spill, helper scripts) is never model-writable.
      if (relPath.split(/[\\/]/)[0] === ".harness") {
        return {
          content: `写入失败：拒绝修改 .harness/ 运行目录（harness 内部状态不可由模型写入）：${relPath}`,
          isError: true,
        };
      }
      return withFileLock(file, false, "write", () => {
        // Report only genuinely NEW files (not overwrites), and ignore the
        // harness's own .harness/ runtime data (sessions, scripts, spill).
        const isNew = !existsSync(file);
        const rel = relPath;
        const isHarnessOwn = rel.split(/[\\/]/)[0] === ".harness";
        let oldText = "";
        if (!isNew) {
          // Audit L2: overwriting an existing file needs a fresh read_file,
          // exactly like edit_file, so a write can't silently clobber content
          // changed since the model last looked.
          if (ctx.readTimestamps) {
            const lastReadMtime = ctx.readTimestamps.get(file);
            if (lastReadMtime === undefined) {
              return {
                content: `写入失败：覆盖 ${rel} 前必须先调用 read_file 读取它。`,
                isError: true,
              };
            }
            const currentMtime = statSync(file).mtimeMs;
            if (Math.abs(currentMtime - lastReadMtime) > 1) {
              return {
                content: `写入失败：${rel} 在最近一次 read_file 后已被外部修改，请重新 read_file 确认最新内容后再写入。`,
                isError: true,
              };
            }
          }
          try {
            oldText = readFileSync(file, "utf8");
          } catch {
            oldText = "";
          }
        }
        writeFileAtomic(file, a.content);
        ctx.readTimestamps?.set(file, statSync(file).mtimeMs);
        if (isNew && !isHarnessOwn) ctx.onFileCreated?.(rel);
        return {
          content: `已写入 ${toRel(file, cfg)}（${a.content.length} 字符）`,
          details: { path: file, ...(lineDiffStats(oldText, a.content) ?? {}) },
        };
      }, ctx.signal);
    },
  };

  const editFile: ToolDef = {
    name: "edit_file",
    label: "编辑文件",
    description:
      "用精确字符串替换修改文件：old_string 必须与文件内容完全一致、且在文件中只出现一次。" +
      "必须先 read_file。若匹配不唯一，本工具会拒绝修改并给出提示，请提供更长的上下文再试。",
    parameters: toJSONSchema(editFileSchema),
    parallel: true,
    category: "write",
    execute(args: unknown, ctx: ToolContext): ToolResult | Promise<ToolResult> {
      if (ctx.permissionMode === "read-only") {
        return {
          content: "权限拒绝：当前处于 read-only 模式，禁止修改文件。",
          isError: true,
        };
      }
      const a = editFileSchema.parse(args);
      if (ctx.signal.aborted) return { content: "[运行已取消]", isError: true };
      const file = ctx.resolvePath(a.path, { mustExist: true });
      const relPath = toRel(file, cfg);
      if (relPath.split(/[\\/]/)[0] === ".harness") {
        return {
          content: `编辑失败：拒绝修改 .harness/ 运行目录（harness 内部状态不可由模型写入）：${relPath}`,
          isError: true,
        };
      }
      return withFileLock(file, false, "write", () => {
        if (ctx.readTimestamps) {
          const lastReadMtime = ctx.readTimestamps.get(file);
          if (lastReadMtime === undefined) {
            return {
              content: `编辑失败：修改 ${toRel(file, cfg)} 前必须先调用 read_file 读取它。`,
              isError: true,
            };
          }
          const currentMtime = statSync(file).mtimeMs;
          if (Math.abs(currentMtime - lastReadMtime) > 1) {
            return {
              content: `编辑失败：${toRel(file, cfg)} 在最近一次 read_file 后已被外部修改，请重新 read_file 确认最新内容后再编辑。`,
              isError: true,
            };
          }
        }
        const text = readFileSync(file, "utf8");
        const found = locateForEdit(text, a.old_string);
        if (found.count === 0) {
          return {
            content: `编辑失败：在 ${toRel(file, cfg)} 中找不到 old_string。请重新 read_file 确认原文（注意缩进与换行）。`,
            isError: true,
          };
        }
        if (found.count > 1) {
          return {
            content: `编辑失败：old_string 在 ${toRel(file, cfg)} 中出现 ${found.count} 次，不唯一。请提供更长的上下文使其唯一，或分多次替换。`,
            isError: true,
          };
        }
        // A function replacer, NOT a string: `String.replace(str, str)` treats
        // `$&`, `$1`, `$'`, `` $` `` in the replacement as capture patterns, so
        // editing code that itself contains regex/shell `$1` silently corrupted
        // it. A function's return value is inserted verbatim.
        const newText =
          text.slice(0, found.index) +
          a.new_string +
          text.slice(found.index + found.length);
        writeFileAtomic(file, newText);
        ctx.readTimestamps?.set(file, statSync(file).mtimeMs);
        const note =
          found.mode === "exact"
            ? ""
            : `（已按 ${found.mode} 归一化匹配，原文与 old_string 存在差异）`;
        const snippet = formatEditSnippet(newText, found.index, a.new_string.length);
        return {
          content: `已修改 ${toRel(file, cfg)}${note}\n${snippet}`,
          details: {
            path: file,
            ...(lineDiffStats(a.old_string, a.new_string) ?? {}),
          },
        };
      }, ctx.signal);
    },
  };

  const glob: ToolDef = {
    name: "glob",
    label: "文件匹配",
    description:
      "按 glob 模式查找文件路径，结果按修改时间排序，最多返回 100 条。" +
      "优先用本工具而不是 bash find/ls。",
    parameters: toJSONSchema(globSchema),
    parallel: true,
    category: "read",
    execute(args: unknown, ctx: ToolContext): ToolResult | Promise<ToolResult> {
      const a = globSchema.parse(args);
      const root = ctx.resolvePath(a.path ?? cfg.cwd, { readOnly: true });
      return withFileLock(root, true, "read", () => {
        const re = globToRegex(a.pattern);
        const matches = walk(root, cfg)
          .filter((p) => re.test(toRel(p, cfg).split(sep).join("/")))
          .map((p) => ({ p, m: statSync(p).mtimeMs }))
          .sort((x, y) => y.m - x.m)
          .map((x) => x.p);
        const capped = capResults(matches, cfg, "glob");
        const lines = capped.items.map((p) => toRel(p, cfg));
        const tail = capped.truncated
          ? `\n… 已截断，共 ${capped.total} 个匹配（上限 ${cfg.searchMaxResults}）。请缩小 pattern。`
          : "";
        return {
          content: lines.length ? lines.join("\n") + tail : "（无匹配文件）",
        };
      }, ctx.signal);
    },
  };

  const grep: ToolDef = {
    name: "grep",
    label: "内容搜索",
    description:
      "在文件内容中按正则搜索，输出 文件:行号:内容，最多 100 条。" +
      "优先用本工具而不是 bash rg/grep。",
    parameters: toJSONSchema(grepSchema),
    parallel: true,
    category: "read",
    execute(args: unknown, ctx: ToolContext): ToolResult | Promise<ToolResult> {
      const a = grepSchema.parse(args);
      const root = ctx.resolvePath(a.path ?? cfg.cwd, { readOnly: true });
      return withFileLock(root, true, "read", () => {
        // Bound pattern complexity up front (partial ReDoS hygiene;
        // true protection needs a RE2-style engine, out of scope).
        if (a.pattern.length > 500) {
          return { content: "拒绝搜索：正则过长（上限 500 字符）。请拆成多次简单搜索。", isError: true };
        }
        let re: RegExp;
        try {
          re = new RegExp(a.pattern);
        } catch (e) {
          return {
            content: `无效的正则：${(e as Error).message}`,
            isError: true,
          };
        }
        const hits: string[] = [];
        for (const file of walk(root, cfg)) {
          if (
            a.include &&
            !globToRegex(a.include).test(file.split(sep).pop() ?? "")
          )
            continue;
          let lines: string[];
          try {
            // Skip oversized files instead of loading each whole into
            // memory (grep over a tree of logs/binaries).
            if (statSync(file).size > 5 * 1024 * 1024) continue;
            lines = readFileSync(file, "utf8").split(/\r?\n/);
          } catch {
            continue;
          }
          for (let i = 0; i < lines.length; i++) {
            if (re.test(lines[i]!)) {
              hits.push(
                `${toRel(file, cfg)}:${i + 1}:${lines[i]!.slice(0, 300)}`,
              );
              if (hits.length >= cfg.searchMaxResults + 1) break;
            }
          }
          if (hits.length >= cfg.searchMaxResults + 1) break;
        }
        const capped = capResults(hits, cfg, "grep");
        const tail = capped.truncated
          ? `\n… 已截断，超过 ${cfg.searchMaxResults} 条。请缩小范围。`
          : "";
        return {
          content: hits.length ? capped.items.join("\n") + tail : "（无匹配）",
        };
      }, ctx.signal);
    },
  };

  const listDir: ToolDef = {
    name: "list_dir",
    label: "列目录",
    description:
      "列出目录内容（文件/目录 + 大小）。优先用本工具而不是 bash ls。",
    parameters: toJSONSchema(listDirSchema),
    parallel: true,
    category: "read",
    execute(args: unknown, ctx: ToolContext): ToolResult | Promise<ToolResult> {
      const a = listDirSchema.parse(args);
      const dir = ctx.resolvePath(a.path ?? cfg.cwd, { readOnly: true });
      return withFileLock(dir, true, "read", () => {
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch (e) {
          return {
            content: `无法列目录：${(e as Error).message}`,
            isError: true,
          };
        }
        const lines = entries.map((e) => {
          const full = join(dir, e.name);
          const kind = e.isDirectory() ? "目录" : `${statSync(full).size} B`;
          return `${e.isDirectory() ? "-" : " "} ${e.name}  (${kind})`;
        });
        return { content: lines.length ? lines.join("\n") : "（空目录）" };
      }, ctx.signal);
    },
  };

  return [readFile, writeFile, editFile, glob, grep, listDir];
}
