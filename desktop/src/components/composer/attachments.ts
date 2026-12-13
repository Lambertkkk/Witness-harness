import type { FileAttachment } from "../../types/harness";

/** Real filesystem path for a picked/dropped file (Electron webUtils first). */
export function resolveFilePath(file: File): string {
  const legacy = (file as File & { path?: string }).path;
  if (legacy) return legacy;
  try {
    return window.witness?.getPathForFile?.(file) || file.name;
  } catch {
    return file.name;
  }
}

/** On-disk path only; "" when the File has no backing file (clipboard paste). */
function realFilePath(file: File): string {
  const legacy = (file as File & { path?: string }).path;
  if (legacy) return legacy;
  try {
    return window.witness?.getPathForFile?.(file) ?? "";
  } catch {
    return "";
  }
}

/**
 * Resolve Files to attachment paths, materializing clipboard-pasted
 * bytes (no backing file) through the main process. Previously a
 * pasted screenshot degraded to its bare name ("image.png"): the chip
 * showed, but the server found no such file and silently dropped the
 * image — it never reached the model or the stored history.
 */
/** Per-file intake cap: attachments are inlined into the prompt
 *  (images as base64), so an unbounded file would blow up the
 *  request (and the session log). Files over the cap count as failed. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export async function filesToAttachmentPaths(
  files: FileList | File[],
): Promise<{ paths: string[]; failed: number }> {
  const paths: string[] = [];
  let failed = 0;
  for (const file of Array.from(files)) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      failed++;
      continue;
    }
    const real = realFilePath(file);
    if (real) {
      paths.push(real);
      continue;
    }
    try {
      const data = await file.arrayBuffer();
      const saved = await window.witness?.saveAttachmentFile?.(file.name || "pasted-file", data);
      if (saved) paths.push(saved);
      else failed++;
    } catch {
      failed++;
    }
  }
  return { paths, failed };
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export function isImagePath(path: string): boolean {
  const dot = path.toLowerCase().lastIndexOf(".");
  return dot > 0 && IMAGE_EXTENSIONS.has(path.slice(dot));
}

/**
 * Dropped plain text only counts as an attachment when it actually
 * looks like a filesystem path (absolute, single-line). Dragging a
 * sentence of selected text into the composer previously created a
 * chip whose "path" was the sentence itself.
 */
export function looksLikePath(text: string): boolean {
  const t = text.trim();
  if (!t || /[\r\n]/.test(t)) return false;
  return /^[a-zA-Z]:[\\/]/.test(t) || t.startsWith("\\\\") || t.startsWith("/");
}

export function pathToAttachment(path: string): FileAttachment {
  return {
    path,
    name: path.split(/[\\/]/).at(-1) ?? path,
    kind: isImagePath(path) ? "image" : "file",
  };
}

/**
 * Append attachments with the image-capability gate (DSH-style intake):
 * when the selected model is known to be text-only, image paths are
 * refused here (callers toast the reason) instead of being queued and
 * silently dropped or hallucinated over later.
 */
export function addAttachmentsGated(
  prev: FileAttachment[],
  paths: string[],
  supportsImages: boolean | undefined,
): { next: FileAttachment[]; blockedImages: boolean } {
  const filtered =
    supportsImages === false ? paths.filter((p) => !isImagePath(p)) : paths;
  return {
    next: appendAttachments(prev, filtered),
    blockedImages: filtered.length !== paths.length,
  };
}

/** Append attachments, dropping exact duplicates already queued. */
export function appendAttachments(
  prev: FileAttachment[],
  paths: string[],
): FileAttachment[] {
  const seen = new Set(prev.map((a) => a.path));
  const added = paths
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p) => !seen.has(p))
    .map(pathToAttachment);
  return added.length ? [...prev, ...added] : prev;
}

export function filesToPaths(files: FileList | File[]): string[] {
  return Array.from(files).map(resolveFilePath);
}
