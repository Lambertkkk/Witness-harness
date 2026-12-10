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

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export function isImagePath(path: string): boolean {
  const dot = path.toLowerCase().lastIndexOf(".");
  return dot > 0 && IMAGE_EXTENSIONS.has(path.slice(dot));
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
