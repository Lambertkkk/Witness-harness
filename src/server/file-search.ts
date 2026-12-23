import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import { isSensitiveFilePath } from "../tools/helpers.js";

export interface FileSearchHit {
  /** Workspace-relative path with forward slashes. */
  path: string;
  name: string;
  kind: "file" | "folder";
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  "out",
  "target",
  "__pycache__",
  ".harness",
  ".sessions",
]);

const MAX_SCAN = 20_000;

/**
 * Search the workspace tree for the @-mention picker. Confined to `root`:
 * symlinks are never followed and dot-entries are skipped. An empty query
 * returns the shallowest entries first (root files, then nearer folders).
 */
/** All workspace files (relative, sorted) for the Files panel tree. */
export function listWorkspaceFiles(root: string, cap = 5000): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  let scanned = 0;
  const walk = (dir: string): void => {
    if (out.length >= cap || scanned > MAX_SCAN) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= cap || ++scanned > MAX_SCAN) return;
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
      else if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out.sort();
}

export interface SessionContentHit {
  id: string;
  title?: string;
  cwd: string;
  model: string;
  createdAt?: string;
  updatedAt?: string;
  turnCount?: number;
  snippet: string;
}

/** Extract the visible text of a persisted user/assistant event, if any. */
function eventText(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as { type?: unknown; content?: unknown };
  if (e.type !== "item/user" && e.type !== "item/assistant") return null;
  if (typeof e.content === "string") return e.content;
  if (Array.isArray(e.content)) {
    return e.content
      .filter(
        (b): b is { type: "text"; text: string } =>
          !!b && typeof b === "object" && (b as { type?: unknown }).type === "text",
      )
      .map((b) => b.text)
      .join("");
  }
  return null;
}

/**
 * Full-text search over persisted session logs (most recent 200 files).
 * Returns the first matching snippet per session. Title/first-prompt
 * matching is handled by the caller's summary list; this is content only.
 */
export function searchSessionContents(
  summaries: Array<{
    id: string;
    file: string;
    title?: string;
    model: string;
    createdAt?: string;
    updatedAt?: string;
    turnCount?: number;
  }>,
  query: string,
  cwd: string,
  limit = 20,
): SessionContentHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SessionContentHit[] = [];
  for (const s of summaries.slice(0, 200)) {
    if (hits.length >= limit) break;
    let lines: string[];
    try {
      lines = readFileSync(s.file, "utf8").split(/\r?\n/);
    } catch {
      continue;
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      let text: string | null = null;
      try {
        text = eventText(JSON.parse(line));
      } catch {
        continue;
      }
      if (!text) continue;
      const at = text.toLowerCase().indexOf(q);
      if (at === -1) continue;
      const snippet = text
        .slice(Math.max(0, at - 40), at + q.length + 60)
        .replace(/\s+/g, " ")
        .trim();
      hits.push({
        id: s.id,
        title: s.title,
        cwd,
        model: s.model,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        turnCount: s.turnCount,
        snippet,
      });
      break;
    }
  }
  return hits;
}

export function searchWorkspaceFiles(root: string, query: string, limit = 20): FileSearchHit[] {
  if (!existsSync(root)) return [];
  const q = query.trim().toLowerCase();
  const cap = Math.max(1, Math.min(limit, 50));
  const hits: Array<FileSearchHit & { score: number }> = [];
  let scanned = 0;

  const walk = (dir: string): void => {
    if (scanned > MAX_SCAN) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++scanned > MAX_SCAN) return;
      if (entry.isSymbolicLink()) continue;
      const { name } = entry;
      if (name.startsWith(".")) continue;
      const isDir = entry.isDirectory();
      if (isDir && SKIP_DIRS.has(name)) continue;
      if (!isDir && !entry.isFile()) continue;

      const rel = relative(root, join(dir, name)).split(sep).join("/");
      const full = join(dir, name);
      // Audit L4: never surface credential files in the @-mention picker.
      if (!isDir && isSensitiveFilePath(full)) continue;
      if (!q || rel.toLowerCase().includes(q)) {
        const base = name.toLowerCase().includes(q) ? 0 : 1000;
        hits.push({ path: rel, name, kind: isDir ? "folder" : "file", score: base + rel.length });
      }
      if (isDir) walk(full);
    }
  };

  walk(root);
  hits.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path));
  return hits.slice(0, cap).map(({ score: _score, ...hit }) => hit);
}

/* ---- confined file read/write for the preview panel ---- */

export type WorkspaceFileKind = "text" | "pdf" | "docx" | "image" | "binary";

export interface WorkspaceFileRead {
  kind: WorkspaceFileKind;
  /** Absolute resolved path (for file:// embedding / external open). */
  absPath: string;
  size: number;
  content?: string;
  truncated?: boolean;
}

const MAX_READ_BYTES = 512 * 1024;

const IMAGE_EXTS = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/;

function kindOf(absPath: string): WorkspaceFileKind {
  const lower = absPath.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".docx")) return "docx";
  if (IMAGE_EXTS.test(lower)) return "image";
  if (
    /\.(zip|gz|tar|7z|rar|exe|dll|so|dylib|wasm|mp3|mp4|mov|avi|woff2?|ttf|otf|eot)$/.test(
      lower,
    )
  ) {
    return "binary";
  }
  return "text";
}

function isInsidePath(root: string, p: string): boolean {
  const r = process.platform === "win32" ? root.toLowerCase() : root;
  const v = process.platform === "win32" ? p.toLowerCase() : p;
  return v === r || v.startsWith(r + sep);
}

/**
 * Resolve `rel` inside `root`; undefined when it escapes (or is absolute
 * elsewhere). Lexical containment is not enough: a symlink inside the
 * workspace can point outside it, so the REAL path (of the target, or
 * of its nearest existing ancestor for not-yet-created writes) must
 * also stay inside the real root. Returns the real path so later IO
 * cannot re-cross a link.
 */
export function confineToRoot(root: string, rel: string): string | undefined {
  const absRoot = resolve(root);
  const abs = resolve(absRoot, rel);
  if (!isInsidePath(absRoot, abs)) return undefined;
  try {
    const realRoot = realpathSync(absRoot);
    let realTarget: string;
    if (existsSync(abs)) {
      realTarget = realpathSync(abs);
    } else {
      let ancestor = dirname(abs);
      const rest: string[] = [];
      while (!existsSync(ancestor)) {
        rest.unshift(basename(ancestor));
        const parent = dirname(ancestor);
        if (parent === ancestor) return undefined;
        ancestor = parent;
      }
      realTarget = join(realpathSync(ancestor), ...rest, basename(abs));
    }
    return isInsidePath(realRoot, realTarget) ? realTarget : undefined;
  } catch {
    return undefined;
  }
}

export function readWorkspaceFile(root: string, rel: string): WorkspaceFileRead | undefined {
  const abs = confineToRoot(root, rel);
  if (!abs || !existsSync(abs)) return undefined;
  // Audit L4: the preview panel must apply the same credential-file block as
  // read_file (isSensitiveFilePath also keeps .env.example/.sample/.template).
  if (isSensitiveFilePath(abs)) return undefined;
  let size: number;
  try {
    const stat = statSync(abs);
    if (!stat.isFile()) return undefined;
    size = stat.size;
  } catch {
    return undefined;
  }
  const kind = kindOf(abs);
  if (kind === "docx") {
    const text = extractDocxText(abs);
    return {
      kind,
      absPath: abs,
      size,
      ...(text ? { content: text } : {}),
    };
  }
  if (kind !== "text") return { kind, absPath: abs, size };
  const buf = readFileSync(abs);
  const truncated = buf.length > MAX_READ_BYTES;
  const slice = truncated ? buf.subarray(0, MAX_READ_BYTES) : buf;
  // NUL byte in the first chunk ⇒ treat as binary, not text.
  if (slice.includes(0)) return { kind: "binary", absPath: abs, size };
  return {
    kind,
    absPath: abs,
    size,
    content: slice.toString("utf8"),
    ...(truncated ? { truncated: true } : {}),
  };
}

/** Minimal ZIP member reader (stored + deflate) for `word/document.xml`. */
function readZipMember(buf: Buffer, wanted: string): string | undefined {
  // Find End Of Central Directory (last 64KB).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return undefined;
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) return undefined;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    if (name === wanted) {
      const localNameLen = buf.readUInt16LE(localOffset + 26);
      const localExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const data = buf.subarray(dataStart, dataStart + compressedSize);
      // Cap inflated size: a crafted docx must not expand unbounded.
      const raw =
        method === 8
          ? inflateRawSync(data, { maxOutputLength: 16 * 1024 * 1024 })
          : data;
      return raw.toString("utf8");
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return undefined;
}

function extractDocxText(absPath: string): string | undefined {
  try {
    const xml = readZipMember(readFileSync(absPath), "word/document.xml");
    if (!xml) return undefined;
    const withBreaks = xml
      .replace(/<\/w:p>/g, "\n")
      .replace(/<w:tab[^>]*\/?>/g, "\t")
      .replace(/<[^>]+>/g, "");
    const decoded = withBreaks
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
    const lines = decoded.split("\n").map((l) => l.trim()).filter(Boolean);
    return lines.length ? lines.join("\n") : undefined;
  } catch {
    return undefined;
  }
}

export function writeWorkspaceFile(root: string, rel: string, content: string): boolean {
  // Audit L4: reject credential files using the shared rule (absolute path,
  // so directory-scoped stores like ~/.aws/credentials are covered too).
  // `.env.example/.sample/.template` stay allowed by isSensitiveFilePath.
  const abs = confineToRoot(root, rel);
  if (!abs) return false;
  if (isSensitiveFilePath(abs)) return false;
  try {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
    return true;
  } catch {
    return false;
  }
}
