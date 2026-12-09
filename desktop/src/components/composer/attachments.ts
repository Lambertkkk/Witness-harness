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

export function pathToAttachment(path: string): FileAttachment {
  return {
    path,
    name: path.split(/[\\/]/).at(-1) ?? path,
    kind: "file",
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
