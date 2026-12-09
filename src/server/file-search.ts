import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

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
      if (!q || rel.toLowerCase().includes(q)) {
        const base = name.toLowerCase().includes(q) ? 0 : 1000;
        hits.push({ path: rel, name, kind: isDir ? "folder" : "file", score: base + rel.length });
      }
      if (isDir) walk(join(dir, name));
    }
  };

  walk(root);
  hits.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path));
  return hits.slice(0, cap).map(({ score: _score, ...hit }) => hit);
}
