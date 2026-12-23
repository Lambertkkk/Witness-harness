import {
  readlinkSync,
  lstatSync,
  realpathSync,
  existsSync,
  statSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import {
  dirname,
  basename,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

import type {
  ApprovalAnswer,
  Config,
  StreamEvent,
  ToolContext,
  ToolResult,
} from "../core/types.js";

/**
 * Canonicalize + confine a path to the workspace. Throws on escape.
 *
 * ADR 0029: a path that does not exist yet must STILL be canonicalised. The
 * old code called realpathSync only when the target already existed, so
 * `workspace/link/new.txt` (where `link` is a symlink to somewhere outside)
 * passed the prefix check while the OS actually wrote outside the workspace.
 * Resolve the nearest existing ancestor instead, then re-attach the remainder.
 */
const SAFE_ENV_TEMPLATE = /^\.env\.(example|sample|template)$/i;

/** Files that hold credentials/keys and must never be read/edited directly by the model. */
export function isSensitiveFilePath(absPath: string): boolean {
  const norm = absPath.replace(/\\/g, "/");
  const base = basename(norm);
  if (/^\.env(\..+)?$/i.test(base) && !SAFE_ENV_TEMPLATE.test(base)) {
    return true;
  }
  if (/^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.pub)?$/i.test(base)) {
    return !base.toLowerCase().endsWith(".pub");
  }
  if (/\.(pem|key|p12|pfx)$/i.test(base)) return true;
  if (
    /^(\.npmrc|\.netrc|_netrc|\.pypirc|\.git-credentials|\.claude\.json)$/i.test(
      base,
    )
  )
    return true;
  if (/^credentials(\.(json|ya?ml|ini|txt))?$/i.test(base)) return true;
  if (/(^|\/)\.git\/config$/i.test(norm)) return true;
  if (/(^|\/)\.harness\/shadow\.git(\/|$)/i.test(norm)) return true;
  // Credential stores inside well-known config directories.
  if (/(^|\/)\.claude\/(settings(\.local)?\.json|\.credentials\.json)$/i.test(norm))
    return true;
  if (/(^|\/)\.aws\/credentials$/i.test(norm)) return true;
  if (/(^|\/)\.kube\/config$/i.test(norm)) return true;
  if (/(^|\/)\.docker\/config\.json$/i.test(norm)) return true;
  if (/(^|\/)\.ssh\/(config|authorized_keys)$/i.test(norm)) return true;
  if (/(^|\/)\.gnupg\//i.test(norm)) return true;
  return false;
}

export function confinePath(
  p: string,
  cfg: Config,
  opts: { mustExist?: boolean; allowSensitive?: boolean; readOnly?: boolean } = {},
): string {
  const abs = isAbsolute(p) ? resolve(p) : resolve(cfg.cwd, p);
  const canonical = canonicalizeNearest(abs);
  const tier = cfg.sandboxMode ?? "workspace";

  const under = (root: string): boolean => {
    const rel = relative(resolve(root), canonical);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  const sensitiveBlocked = !opts.allowSensitive && isSensitiveFilePath(canonical);
  const sensitiveError = () =>
    new Error(
      `[sandbox: 敏感凭据文件，拒绝访问 ${p}；如需查看配置请使用环境变量或 .env.example]`,
    );

  if (under(cfg.workspaceRoot)) {
    if (sensitiveBlocked) throw sensitiveError();
    if (opts.mustExist && !existsSync(canonical))
      throw new Error(`文件不存在：${p}`);
    return canonical;
  }
  // "off": the user explicitly opted out of confinement (credential
  // files above stay blocked in every tier).
  if (tier === "off") {
    if (sensitiveBlocked) throw sensitiveError();
    if (opts.mustExist && !existsSync(canonical))
      throw new Error(`文件不存在：${p}`);
    return canonical;
  }
  // "trusted": read-only escape hatch for the skill/plugin directories
  // the system prompt itself tells the model to read (SKILL.md etc.).
  // Writes outside the workspace stay blocked in this tier.
  if (tier === "trusted" && opts.readOnly) {
    for (const root of cfg.extraReadRoots ?? []) {
      if (!under(root)) continue;
      if (sensitiveBlocked) throw sensitiveError();
      if (opts.mustExist && !existsSync(canonical))
        throw new Error(`文件不存在：${p}`);
      return canonical;
    }
  }
  throw new Error(
    `[sandbox: 路径越界，拒绝访问 ${p}；工作区为 ${cfg.workspaceRoot}，沙箱模式为 ${tier}]`,
  );
}

/**
 * realpath the deepest existing ancestor of `abs` and re-append the rest.
 * Symlinks anywhere along the existing part are resolved even when the final
 * component does not exist yet.
 *
 * ADR 0031: `existsSync` FOLLOWS symlinks, so a DANGLING link (one whose target
 * does not exist yet) reported false — the walk skipped it and accepted the
 * in-workspace parent while the OS would still follow the link on write,
 * creating the file outside the workspace. Use `lstatSync` (no follow) so a link
 * is resolved on its own terms.
 */
function canonicalizeNearest(abs: string): string {
  let head = abs;
  const tail: string[] = [];
  // Walk up until something exists (or we hit the filesystem root).
  while (true) {
    let isLink = false;
    try {
      // lstat does NOT follow the link, so it sees a dangling link as existing.
      lstatSync(head);
      isLink = lstatSync(head).isSymbolicLink();
    } catch {
      isLink = false;
    }
    if (isLink) {
      // Resolve the link target itself. If it is dangling, realpathSync throws;
      // fall back to reading the raw link text so the escape is still caught.
      try {
        const real = realpathSync(head);
        return tail.length ? join(real, ...tail.reverse()) : real;
      } catch {
        try {
          const target = readlinkSync(head);
          const absTarget = isAbsolute(target)
            ? target
            : resolve(dirname(head), target);
          return tail.length ? join(absTarget, ...tail.reverse()) : absTarget;
        } catch {
          /* unreadable link: keep walking up */
        }
      }
    }
    try {
      if (existsSync(head)) {
        const real = realpathSync(head);
        return tail.length ? join(real, ...tail.reverse()) : real;
      }
    } catch {
      /* unreadable: keep walking up */
    }
    const parent = dirname(head);
    if (parent === head) break; // reached the root
    tail.push(basename(head));
    head = parent;
  }
  return abs;
}

export function makeToolContext(
  cfg: Config,
  signal: AbortSignal,
  askApproval: (
    reason: string,
    opts?: { scope?: string },
  ) => Promise<ApprovalAnswer>,
  onUpdate?: (t: string) => void,
  onFileCreated?: (path: string) => void,
  emitEvent?: (e: StreamEvent) => void,
  readTimestamps?: Map<string, number>,
): ToolContext {
  return {
    cwd: cfg.cwd,
    workspaceRoot: cfg.workspaceRoot,
    signal,
    permissionMode: cfg.permissionMode,
    onUpdate,
    askApproval,
    onFileCreated,
    emitEvent,
    resolvePath: (p, opts) => confinePath(p, cfg, opts),
    readTimestamps,
  };
}

/**
 * Result size policy (ADR 0002 / Claude Code constraints):
 *  - Successful large result -> spill to a file, return its PATH + short preview.
 *  - Failed large result -> head+tail excerpt only, NO path.
 */
/**
 * Build the tool result for a refusal (ADR 0030).
 *
 * When the user typed guidance, it goes back to the model verbatim. A bare
 * "用户拒绝了" gives the model nothing to work with, so it retries variations of
 * the same idea and the user has to refuse repeatedly.
 */
export function refusalResult(ans: ApprovalAnswer, what: string): ToolResult {
  if (ans.decision === "cancel") {
    return {
      content: `用户中止了整个任务（在确认「${what}」时选择取消）。不要再继续尝试，停止并等待用户的新指示。`,
      isError: true,
    };
  }
  const fb = ans.feedback?.trim();
  if (fb) {
    return {
      content: `用户拒绝了${what}，并给出了明确指示：${fb}\n请按这个指示调整方案，不要重复原来的做法。`,
      isError: true,
    };
  }
  return { content: `用户拒绝了${what}。`, isError: true };
}

/**
 * Spill retention policy (ADR 0048).
 *
 * Large tool results are written to `.harness/spill/` so the model can page
 * them back with read_file. They were never deleted, so a long session left
 * hundreds of MB behind. We keep a bounded recent window and drop the rest.
 */
export const SPILL_MAX_FILES = 200;
export const SPILL_MAX_TOTAL_BYTES = 64 * 1024 * 1024; // 64 MiB
export const SPILL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/** Run the sweep at most this often in a long-lived process. */
const SPILL_SWEEP_INTERVAL_MS = 60_000;
let lastSpillSweepAt = 0;

export type SpillSweepResult = { deleted: number; freedBytes: number };

/**
 * Delete the oldest spill files beyond the retention window.
 *
 * Best-effort and never throws: a failed cleanup must not affect a tool
 * result. Deletion order is oldest-first, so the most recent results — the
 * ones the model is most likely still reading — survive.
 */
export function sweepSpillDir(
  workspaceRoot: string,
  opts: {
    maxFiles?: number;
    maxTotalBytes?: number;
    maxAgeMs?: number;
    now?: number;
  } = {},
): SpillSweepResult {
  return sweepDirectory(join(workspaceRoot, ".harness", "spill"), {
    maxFiles: opts.maxFiles ?? SPILL_MAX_FILES,
    maxTotalBytes: opts.maxTotalBytes ?? SPILL_MAX_TOTAL_BYTES,
    maxAgeMs: opts.maxAgeMs ?? SPILL_MAX_AGE_MS,
    now: opts.now,
  });
}

/** Throttled wrapper: sweeps at most once per minute per process. */
export function maybeSweepSpill(workspaceRoot: string): void {
  const now = Date.now();
  if (now - lastSpillSweepAt < SPILL_SWEEP_INTERVAL_MS) return;
  lastSpillSweepAt = now;
  // Script temps are removed on every normal exit path; a hard kill (SIGKILL,
  // power loss) can leave them behind, so sweep them on the same cadence.
  sweepSpillDir(workspaceRoot);
  sweepDirectory(join(workspaceRoot, ".harness", "scripts"), {
    maxFiles: 50,
    maxTotalBytes: 8 * 1024 * 1024,
    maxAgeMs: 60 * 60 * 1000,
  });
}

/** Generic oldest-first retention sweep for a harness-owned directory. */
export function sweepDirectory(
  dir: string,
  opts: {
    maxFiles: number;
    maxTotalBytes: number;
    maxAgeMs: number;
    now?: number;
  },
): SpillSweepResult {
  const now = opts.now ?? Date.now();
  const result: SpillSweepResult = { deleted: 0, freedBytes: 0 };
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return result;
  }
  const entries: { path: string; mtimeMs: number; size: number }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      const st = statSync(path);
      if (!st.isFile()) continue;
      entries.push({ path, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      /* skip */
    }
  }
  // Newest first. Files written inside the same millisecond share an mtime,
  // so break the tie on the file name — otherwise a sweep is non-deterministic
  // and a test (or a user) sees an arbitrary subset survive.
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path));
  let kept = 0;
  let keptBytes = 0;
  for (const e of entries) {
    if (
      now - e.mtimeMs > opts.maxAgeMs ||
      kept >= opts.maxFiles ||
      keptBytes + e.size > opts.maxTotalBytes
    ) {
      try {
        unlinkSync(e.path);
        result.deleted++;
        result.freedBytes += e.size;
      } catch {
        /* leave for next sweep */
      }
      continue;
    }
    kept++;
    keptBytes += e.size;
  }
  return result;
}

/** Reset the sweep throttle (tests only). */
export function resetSpillSweepThrottle(): void {
  lastSpillSweepAt = 0;
}

export function finalizeResult(
  text: string,
  cfg: Config,
  isError: boolean,
  label: string,
  maxOverride?: number,
): ToolResult {
  const max = maxOverride ?? cfg.toolResultMaxChars;
  if (text.length <= max)
    return { content: text, isError: isError || undefined };

  if (isError) {
    const head = text.slice(0, Math.floor(max * 0.6));
    const tail = text.slice(-Math.floor(max * 0.3));
    return {
      content: `${head}\n\n… [失败输出已裁剪，共 ${text.length} 字符；仅保留头尾，未提供落盘路径] …\n\n${tail}`,
      isError: true,
    };
  }

  // Spill INSIDE the workspace so read_file can actually read it back.
  // Previously spilled to tmpdir() which confinePath() blocks — the model
  // could never read the spilled file.
  const dir = join(cfg.workspaceRoot, ".harness", "spill");
  mkdirSync(dir, { recursive: true });
  // ADR 0048: bounded retention — sweep before writing the new file so the
  // directory never accumulates unbounded across a long session.
  maybeSweepSpill(cfg.workspaceRoot);
  const file = join(
    dir,
    `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`,
  );
  writeFileSync(file, text, "utf8");
  const preview = text.slice(0, 500);
  return {
    content: `结果过大（${text.length} 字符），已落盘到：${file}\n可用 read_file 配合 offset/limit 分段读取。\n\n--- 前 500 字符预览 ---\n${preview}`,
    details: { spilledTo: file, originalChars: text.length },
  };
}

/** Truncate a directory listing / search result set. */
export function capResults<T>(
  items: T[],
  cfg: Config,
  what: string,
): { items: T[]; truncated: boolean; total: number } {
  const total = items.length;
  if (total <= cfg.searchMaxResults) return { items, truncated: false, total };
  return {
    items: items.slice(0, cfg.searchMaxResults),
    truncated: true,
    total,
  };
}

export function ensureParentDir(file: string): void {
  const d = dirname(file);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
}

export function describeStat(p: string): string {
  try {
    const s = statSync(p);
    return s.isDirectory() ? "目录" : `文件 ${s.size} 字节`;
  } catch {
    return "不存在";
  }
}
