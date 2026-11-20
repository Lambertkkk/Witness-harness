import {
  realpathSync,
  existsSync,
  statSync,
  mkdirSync,
  writeFileSync,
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
export function confinePath(
  p: string,
  cfg: Config,
  opts: { mustExist?: boolean } = {},
): string {
  const abs = isAbsolute(p) ? resolve(p) : resolve(cfg.cwd, p);
  const canonical = canonicalizeNearest(abs);

  const rel = relative(cfg.workspaceRoot, canonical);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    if (opts.mustExist && !existsSync(canonical))
      throw new Error(`文件不存在：${p}`);
    return canonical;
  }
  throw new Error(
    `[sandbox: 路径越界，拒绝访问 ${p}；工作区为 ${cfg.workspaceRoot}]`,
  );
}

/**
 * realpath the deepest existing ancestor of `abs` and re-append the rest.
 * Symlinks anywhere along the existing part are therefore resolved even when
 * the final component does not exist yet.
 */
function canonicalizeNearest(abs: string): string {
  let head = abs;
  const tail: string[] = [];
  // Walk up until something exists (or we hit the filesystem root).
  while (true) {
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

export function finalizeResult(
  text: string,
  cfg: Config,
  isError: boolean,
  label: string,
): ToolResult {
  const max = cfg.toolResultMaxChars;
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
