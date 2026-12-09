import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../core/types.js";
import { ShadowRepo } from "../core/checkpoint.js";

export interface DiffFile {
  path: string;
  status: "added" | "modified" | "deleted" | "unknown";
  patch: string;
}

/** Paths that never belong in a review panel. */
const NOISE = [
  /(^|\/)node_modules\//,
  /(^|\/)\.git\//,
  /(^|\/)\.harness\//,
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)\.next\//,
  /(^|\/)coverage\//,
  /\.lock$/,
];

const isNoise = (p: string) => NOISE.some((re) => re.test(p));

/** Cap the synthetic patch for a brand-new file so the panel stays responsive. */
const MAX_NEW_FILE_LINES = 400;

/** Build an all-additions patch for a file the shadow repo has never seen. */
function newFilePatch(abs: string, rel: string): string {
  let text: string;
  try {
    if (statSync(abs).size > 512 * 1024) {
      return `(new file too large to preview: ${rel})`;
    }
    text = readFileSync(abs, "utf8");
  } catch {
    return "(new binary or unreadable file)";
  }
  if (text.includes("\u0000")) return "(new binary file)";

  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const shown = lines.slice(0, MAX_NEW_FILE_LINES);

  const body = shown.map((l) => `+${l}`).join("\n");
  const tail =
    lines.length > shown.length
      ? `\n\\ … ${lines.length - shown.length} more lines`
      : "";
  return `@@ -0,0 +1,${shown.length} @@\n${body}${tail}`;
}

/**
 * List changed workspace paths, expanding untracked directories.
 *
 * `ShadowRepo.changedFiles()` uses plain `git status --porcelain`, which folds
 * a brand-new directory into a single `?? dir/` entry. A review panel needs the
 * actual files, so we re-run status with `-uall` here instead of changing the
 * shared helper (its collapsing behaviour is fine for /undo).
 */
function changedFilesExpanded(workspaceRoot: string, gitDir: string): string[] {
  const r = spawnSync(
    "git",
    [`--git-dir=${gitDir}`, `--work-tree=${workspaceRoot}`, "status", "--porcelain", "-uall"],
    { encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0 || !r.stdout) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

export function workspaceDiff(cfg: Config): DiffFile[] {
  const shadow = new ShadowRepo(cfg.workspaceRoot);
  if (!existsSync(shadow.gitDir)) return [];
  const changed = changedFilesExpanded(cfg.workspaceRoot, shadow.gitDir).filter(
    (p) => !isNoise(p),
  );
  if (!changed.length) return [];

  const out: DiffFile[] = [];
  for (const rel of changed) {
    const abs = join(cfg.workspaceRoot, rel);
    const r = spawnSync(
      "git",
      [
        `--git-dir=${shadow.gitDir}`,
        `--work-tree=${cfg.workspaceRoot}`,
        "diff",
        "--no-ext-diff",
        "--",
        rel,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const patch = (r.stdout || "").trim();

    if (patch) {
      out.push({ path: rel, status: "modified", patch });
      continue;
    }
    if (!existsSync(abs)) {
      out.push({ path: rel, status: "deleted", patch: "" });
      continue;
    }
    out.push({ path: rel, status: "added", patch: newFilePatch(abs, rel) });
  }
  return out;
}
