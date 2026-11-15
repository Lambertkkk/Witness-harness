/**
 * ADR 0017 — file input (DeepSeek Files API).
 *
 * Two-step flow per official docs:
 *   1. POST /files  (multipart, `purpose` MUST precede `file`) -> file_id
 *      Parsing happens synchronously; the response only returns once done.
 *   2. Reference the file_id from a chat message.
 *
 * LIVE-VERIFIED wire format for Chat Completions (docs only show Messages):
 *   { "type": "file", "file_id": "file-api-..." }
 *   - `type: "document"` is rejected (422 unknown variant)
 *   - `file: { file_id }` is rejected (400 file must have a file_id or file_data)
 */
import { readFileSync, statSync, existsSync } from "node:fs";
import { basename, extname } from "node:path";

export type UploadPurpose =
  /** Plain text / tables / ebooks — converted to Markdown, NOT billed. */
  | "user_data"
  /** PDF/Office/images — text only, figures dropped. Billed per page. */
  | "text_recognition"
  /** Like text_recognition but keeps cropped figures. Billed per page. */
  | "rich_layout_recognition";

export type UploadedFile = {
  id: string;
  filename: string;
  bytes: number;
  purpose: UploadPurpose;
};

/** Extensions that need no parsing (free `user_data` upload). */
const TEXT_EXT = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".html",
  ".htm",
  ".log",
  ".sql",
  ".ini",
  ".toml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".ps1",
  ".bat",
  ".lua",
  ".kt",
  ".swift",
  ".scala",
  ".r",
  ".m",
  ".vue",
  ".svelte",
  ".xlsx",
  ".xls",
  ".epub",
  ".mobi",
]);

/** Pick the cheapest correct purpose for a file. */
export function purposeFor(filename: string): UploadPurpose {
  return TEXT_EXT.has(extname(filename).toLowerCase())
    ? "user_data"
    : "text_recognition";
}

export const MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB per docs

export type UploadOptions = {
  apiKey: string;
  baseURL: string;
  path: string;
  purpose?: UploadPurpose;
  signal?: AbortSignal;
};

/**
 * Upload + parse one file. Throws with a user-readable message on any failure
 * (the API blocks until parsing finishes, so this can take tens of seconds).
 */
export async function uploadFile(opts: UploadOptions): Promise<UploadedFile> {
  const { apiKey, baseURL, path, signal } = opts;
  if (!existsSync(path)) throw new Error(`文件不存在：${path}`);
  const size = statSync(path).size;
  if (size > MAX_FILE_BYTES)
    throw new Error(
      `文件过大（${(size / 1024 / 1024).toFixed(1)}MB），上限 100MB`,
    );
  if (size === 0) throw new Error(`文件为空：${path}`);

  const purpose = opts.purpose ?? purposeFor(path);
  const buf = readFileSync(path);
  const fd = new FormData();
  // ORDER MATTERS: `purpose` must come before `file` or the API returns 400.
  fd.append("purpose", purpose);
  fd.append("file", new Blob([new Uint8Array(buf)]), basename(path));

  const res = await fetch(`${baseURL.replace(/\/$/, "")}/files`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: fd,
    signal,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      msg =
        (JSON.parse(text) as { error?: { message?: string } }).error?.message ??
        msg;
    } catch {
      /* keep raw */
    }
    throw new Error(`上传失败 HTTP ${res.status}: ${msg}`);
  }
  const j = JSON.parse(text) as {
    id: string;
    filename?: string;
    bytes?: number;
  };
  return {
    id: j.id,
    filename: j.filename ?? basename(path),
    bytes: j.bytes ?? size,
    purpose,
  };
}

/** The Chat Completions content block that references an uploaded file. */
export function fileBlock(f: UploadedFile): {
  type: "file";
  file_id: string;
} {
  return { type: "file", file_id: f.id };
}

/**
 * ADR 0017 — recognize what the user just dropped/pasted.
 * Dragging a file into a terminal is just a paste of its path (usually wrapped
 * in quotes by Windows Terminal / Explorer). Returns null for a normal prompt.
 */
export function detectAttachment(
  raw: string,
): { kind: "file"; ref: string } | { kind: "url"; ref: string } | null {
  let s = raw.trim();
  // Strip surrounding quotes / shell copy artifacts from a drag-and-drop paste.
  s = s.replace(/^["'&]+|["'&]+$/g, "").trim();
  if (!s) return null;
  if (/^https?:\/\/\S+$/i.test(s) && !/\s/.test(s))
    return { kind: "url", ref: s };
  // A local path may contain spaces (quoted above) — accept it as long as it
  // resolves to an existing regular file.
  try {
    if (existsSync(s) && statSync(s).isFile()) return { kind: "file", ref: s };
  } catch {
    /* not a path */
  }
  return null;
}
