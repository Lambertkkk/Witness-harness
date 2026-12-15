/**
 * ADR 0015 — one-way explore sub-agent.
 *
 * The problem: a broad investigation ("why is this request 403?") forces the
 * MAIN agent to Glob/Grep/Read dozens of files in its own context. That noise
 * evicts working memory (Context Rot) and triggers premature compaction.
 *
 * The fix: dispatch the dirty exploration to a CHILD loop with
 *   - its own Session (a separate JSONL file) -> its context is thrown away,
 *   - a physically read-only toolset (no write/edit/run_script),
 *   - a structured summary contract,
 * and return ONLY a compact report to the parent as a normal tool result.
 */
import { AgentLoop, type RunResult } from "./loop.js";
import type { UsageStats } from "./usage.js";
import { Session } from "./session.js";
import { buildExploreTools } from "../tools/index.js";
import type { BrowserControlFn } from "../tools/browser.js";
import type { DeepSeekAdapter } from "../llm/deepseek.js";
import type {
  ApprovalAnswer,
  CallId,
  Config,
  Message,
  ToolDef,
  ToolResult,
} from "./types.js";

/** Hard caps so a runaway child can never burn the whole budget. */
export const SUBAGENT_MAX_STEPS = 24;
export const SUBAGENT_REPORT_MAX_CHARS = 4000;

export type SubagentReport = {
  objective: string;
  answer: string;
  evidence: string[];
  nextSteps: string[];
  filesRead: number;
  steps: number;
  /** Session file of the child, kept for audit. */
  sessionFile: string;
  /**
   * Tokens the child actually spent (ADR 0028). The parent folds this into its
   * own UsageTracker; without it /status under-reported every exploration.
   */
  usage?: UsageStats;
};

/** Prompt that forces a compact, structured answer instead of a transcript. */
function buildChildPrompt(objective: string): string {
  return [
    "你是一个**只读探索子 Agent**。你的唯一任务是把调研做完，并把结论交给主 Agent。",
    "",
    "## 任务",
    objective,
    "",
    "## 硬约束",
    "- 你**没有写权限**：write_file / edit_file / 写命令一律不可用，不要尝试。",
    "- 你只能读：read_file / glob / grep / list_dir，以及只读 bash（ls/cat/grep/git log/diff/show 等）。",
    "- 不要复述过程。主 Agent 看不到你的中间步骤，只看得到你的最终结论。",
    `- 大范围查找要先用 glob/grep 缩小范围，不要逐个文件硬读。`,
    "",
    "## 输出格式（严格遵守，否则主 Agent 无法使用）",
    "用下面四段，不要写别的：",
    "",
    "结论：<一两句话说清答案>",
    "证据：",
    "- <文件路径:行号> — <该处证明了什么>",
    "- …",
    "建议下一步：",
    "- <主 Agent 应该做什么>",
    "- …",
    "已读文件数：<数字>",
  ].join("\n");
}

/**
 * Extract the structured sections from the child's final text.
 * Tolerant: if the model didn't follow the format, the whole text becomes
 * `answer` so nothing is silently lost.
 */
export function parseReport(raw: string): {
  answer: string;
  evidence: string[];
  nextSteps: string[];
} {
  const text = raw.trim();

  // Match section headers at line boundaries only, avoiding false positives from body text
  const findSection = (
    str: string,
    label: string,
  ): { start: number; contentStart: number } | null => {
    const re = new RegExp(
      `(?:^|\\n)[ \\t]*(?:#{1,4}\\s*|\\*\\*)?${label}(?:\\*\\*)?[ \\t]*[：:]?`,
    );
    const m = re.exec(str);
    if (!m) return null;
    return { start: m.index, contentStart: m.index + m[0].length };
  };

  const grab = (label: string, nextLabels: string[]): string[] => {
    const sec = findSection(text, label);
    if (!sec) return [];
    const after = text.slice(sec.contentStart);
    let end = after.length;
    for (const n of nextLabels) {
      const nextSec = findSection(after, n);
      if (nextSec && nextSec.start < end) end = nextSec.start;
    }
    return after
      .slice(0, end)
      .split("\n")
      .map((l) => l.replace(/^\s*[-*·]\s*/, "").trim())
      .filter(Boolean);
  };

  const conclusionParts = grab("结论", ["证据", "建议下一步", "已读文件数"]);
  const answer = conclusionParts.join("\n").trim();
  const evidence = grab("证据", ["建议下一步", "已读文件数"]);
  const nextSteps = grab("建议下一步", ["已读文件数"]);

  return {
    answer: answer || text.slice(0, 1200),
    evidence: evidence.slice(0, 12),
    nextSteps: nextSteps.slice(0, 8),
  };
}

export type SubagentOptions = {
  cfg: Config;
  parentSession: Session;
  objective: string;
  signal: AbortSignal;
  /** Progress hook: (filesRead, steps) -> TUI one-liner. */
  onProgress?: (filesRead: number, steps: number) => void;
  /** Delegation host (adapter inheritance etc.); see SubagentHost. */
  host?: SubagentHost;
};

/**
 * Run the child loop to completion and return a compact report.
 * The child session is a separate JSONL so its context dies with it.
 */
export async function runExploreSubagent(
  opts: SubagentOptions,
): Promise<SubagentReport> {
  const { cfg, objective, signal, onProgress } = opts;
  const child = Session.create(cfg);
  let filesRead = 0;
  let steps = 0;

  const loop = new AgentLoop(cfg, child, [], [buildChildPrompt(objective)], {
    allowSubagent: false,
    tools: buildExploreTools(cfg),
    adapter: opts.host?.adapter,
    maxSteps: SUBAGENT_MAX_STEPS,
    allowAutoContinue: false,
  });

  const result = await loop.run({
    prompt: objective,
    signal,
    // Read-only toolset: never needs approval. Auto-accept keeps it unattended.
    askApproval: async () => ({ decision: "accept" as const }),
    onEvent: (e) => {
      if (e.type === "tool_start") {
        steps++;
        if (e.name === "read_file" || e.name === "grep" || e.name === "glob")
          filesRead++;
        onProgress?.(filesRead, steps);
      }
    },
  });

  const finalText = finalAssistantText(child);

  const parsed = parseReport(finalText);
  return {
    objective,
    answer: parsed.answer.slice(0, SUBAGENT_REPORT_MAX_CHARS),
    evidence: parsed.evidence,
    nextSteps: parsed.nextSteps,
    filesRead,
    steps,
    sessionFile: child.file,
    usage: loop.usage.get(),
  };
}

/** Render the report as the tool result the MAIN agent sees. */
export function formatReportForParent(r: SubagentReport): string {
  const body = [
    `## 探索子 Agent 报告`,
    `目标：${r.objective}`,
    ``,
    `结论：${r.answer}`,
    ...(r.evidence.length
      ? [``, `证据：`, ...r.evidence.map((e) => `- ${e}`)]
      : []),
    ...(r.nextSteps.length
      ? [``, `建议下一步：`, ...r.nextSteps.map((s) => `- ${s}`)]
      : []),
    ``,
    `（子 Agent 读了 ${r.filesRead} 次文件、共 ${r.steps} 步；其上下文已丢弃，仅此摘要保留。`,
    `子会话：${r.sessionFile}）`,
  ].join("\n");
  return body.slice(0, SUBAGENT_REPORT_MAX_CHARS);
}

/** ToolResult wrapper so failures surface clearly to the parent. */
export function failedReport(err: unknown): ToolResult {
  return {
    content: `探索子 Agent 失败：${(err as Error).message}\n可以缩小范围后重试，或主 Agent 自己检索。`,
    isError: true,
  };
}

/* ===================================================================
 * General sub-agent delegation (DSH-style, ADR 0050).
 *
 * DSH's mature multi-agent calling scheme, adapted to this harness:
 * a model-facing `subagent` tool delegates a self-contained task to
 * a child AgentLoop in its OWN Session. `spawn` starts from an empty
 * conversation; `fork` is seeded with the parent's COMPLETED turns
 * (never the in-flight turn). Foreground calls (one-shot) wait and
 * return only the child's final text; background calls
 * (continuable) register a persistent child that can be steered,
 * interrupted and continued via the control tools. Depth is capped
 * (config subagentMaxDepth, default 1) like DSH's host setting.
 * ================================================================= */

/** Step cap for one general sub-agent run (explore stays at 24). */
export const SUBAGENT_GENERAL_MAX_STEPS = 100;
/** Parent-visible cap on a foreground sub-agent's final text. */
export const SUBAGENT_RESULT_MAX_CHARS = 16_000;

export type SubagentMode = "spawn" | "fork";

export type SubagentChildRef = { id: string; description: string };

/**
 * Host capabilities a child loop inherits from its mounting loop
 * (built by AgentLoop; the desktop LiveSession overrides the
 * approval bridge so child approvals surface in the parent UI).
 */
export type SubagentHost = {
  adapter?: DeepSeekAdapter;
  browserControl?: BrowserControlFn;
  computer?: boolean;
  extraTools?: ToolDef[];
  registry?: SubagentRegistry;
  rootSessionId?: string;
  /** Depth of the agent this host was built for (0 = top-level). */
  depth?: number;
  /** Delegation depth cap override (defaults to config). */
  maxDepth?: number;
  askApproval?: (
    child: SubagentChildRef,
    callId: CallId,
    name: string,
    reason: string,
    opts?: { scope?: string; turnId?: string },
  ) => Promise<ApprovalAnswer>;
};

/** Effective delegation depth limit (config, clamped 0..3, default 1). */
export function resolveSubagentMaxDepth(cfg: Config): number {
  const raw = cfg.subagentMaxDepth ?? 1;
  if (!Number.isFinite(raw)) return 1;
  return Math.min(3, Math.max(0, Math.floor(raw)));
}

/** A child's last non-empty assistant text (its deliverable). */
export function finalAssistantText(session: Session): string {
  return (
    session
      .deriveMessages()
      .filter((m) => m.role === "assistant" && typeof m.content === "string")
      .map((m) => m.content as string)
      .filter((t) => t.trim())
      .at(-1) ?? ""
  );
}

function messageText(content: Message["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("");
}

/**
 * Seed a fresh child session from completed parent messages (fork).
 * Synthetic events go through the same projection as live history,
 * so tool-call/result pairing and reasoning chains survive intact.
 */
export function seedForkSession(child: Session, messages: Message[]): void {
  if (!messages.length) return;
  const turnId = child.newTurnId();
  for (const m of messages) {
    if (m.role === "user") {
      child.append({ type: "item/user", turnId, content: m.content } as never);
    } else if (m.role === "assistant") {
      child.append({
        type: "item/assistant",
        turnId,
        content:
          typeof m.content === "string"
            ? m.content
            : messageText(m.content) || null,
        ...(m.reasoning_content !== undefined
          ? { reasoning_content: m.reasoning_content }
          : {}),
        ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
      } as never);
    } else if (m.role === "tool") {
      const blocks = Array.isArray(m.content) ? m.content : [];
      const images = blocks.filter((b) => b.type === "image") as never[];
      child.append({
        type: "item/toolResult",
        turnId,
        callId: child.asCallId(m.tool_call_id),
        ok: true,
        content: Array.isArray(m.content)
          ? messageText(m.content)
          : String(m.content ?? ""),
        ...(images.length ? { images } : {}),
      } as never);
    }
  }
}

function buildGeneralChildPrompt(
  description: string,
  mode: SubagentMode,
): string {
  return [
    "## 子 Agent 身份",
    mode === "fork"
      ? "你是一个子 Agent。你的对话开头是父 Agent 已完成的历史轮次（不含正在进行的那一轮）；在此基础上完成下面这次委派。不要复述历史，直接推进任务。"
      : "你是一个子 Agent，在独立的上下文中工作，看不到父 Agent 的任何对话。下面这次委派的任务是完整的，所需信息都在任务里。",
    "",
    "## 委派任务",
    description,
    "",
    "## 约束",
    "- 你与父 Agent、以及可能并行的其它子 Agent 共享同一工作区：只改任务范围内的文件，修改前先读；不要动无关文件。",
    "- 中间步骤父 Agent 看不到。你的最终回复就是交付物：给父 Agent 可直接使用的结果，不要复述过程，不要写寒暄式开场。",
    "- 需要审批的操作会被拒绝或获批，请按拒绝时的指示调整，不要原样重试。",
    "- 深度已达上限时不要尝试再次委派（subagent/explore 会返回错误）。",
  ].join("\n");
}

export type SubagentRunParams = {
  cfg: Config;
  parentSession: Session;
  /** Reuse an existing child session (continuable reactivation). */
  childSession?: Session;
  description: string;
  prompt: string;
  mode: SubagentMode;
  signal: AbortSignal;
  steering?: () => string | undefined;
  host?: SubagentHost;
  /** Caller depth (0 = top-level agent). Child runs at depth+1. */
  depth?: number;
  onProgress?: (steps: number) => void;
};

export type SubagentRunResult = {
  finalText: string;
  reason: RunResult["reason"];
  steps: number;
  usage?: UsageStats;
  sessionFile: string;
  sessionId: string;
  child: Session;
};

/**
 * Run one general sub-agent to completion on `childSession` (or a
 * fresh/forked one). Intermediate steps stay in the child session;
 * only the final assistant text comes back.
 */
export async function runSubagentRun(
  params: SubagentRunParams,
): Promise<SubagentRunResult> {
  const { cfg, parentSession, prompt, description, mode, signal } = params;
  const host = params.host;
  const depth = params.depth ?? 0;

  const child = params.childSession ?? Session.create(cfg);
  if (!params.childSession && mode === "fork") {
    seedForkSession(child, parentSession.completedMessages());
  }

  // Internal controller so a child's own "cancel" approval can stop
  // it without aborting the parent's signal.
  const ac = new AbortController();
  const onParentAbort = () => ac.abort();
  if (signal.aborted) ac.abort();
  else signal.addEventListener("abort", onParentAbort, { once: true });

  const loop = new AgentLoop(
    cfg,
    child,
    host?.extraTools ?? [],
    [buildGeneralChildPrompt(description, mode)],
    {
      adapter: host?.adapter,
      browserControl: host?.browserControl,
      computer: host?.computer,
      subagentDepth: depth + 1,
      subagentHost: host,
      maxSteps: SUBAGENT_GENERAL_MAX_STEPS,
      allowAutoContinue: false,
    },
  );

  let steps = 0;
  try {
    const result = await loop.run({
      prompt,
      signal: ac.signal,
      requestAbort: () => ac.abort(),
      askApproval: (callId, name, reason, opts) => {
        if (host?.askApproval) {
          return host.askApproval(
            { id: child.id as string, description },
            callId,
            name,
            reason,
            opts,
          );
        }
        // No host bridge (bare core use): never silently accept a
        // mutating action nobody approved.
        return Promise.resolve({
          decision: "decline",
          feedback: "子 Agent 无审批通道，该操作被拒绝。",
        } as ApprovalAnswer);
      },
      steering: params.steering,
      onEvent: (e) => {
        if (e.type === "tool_start") {
          steps++;
          params.onProgress?.(steps);
        }
      },
    });
    return {
      finalText: finalAssistantText(child),
      reason: result.reason,
      steps,
      usage: loop.usage.get(),
      sessionFile: child.file,
      sessionId: child.id as string,
      child,
    };
  } finally {
    signal.removeEventListener("abort", onParentAbort);
  }
}

/** Notice text delivered to the parent when a background child settles. */
export function formatSettlementNotice(entry: {
  id: string;
  description: string;
  lastReason?: string;
  finalText?: string;
  steps: number;
}): string {
  const shown = (entry.finalText ?? "").slice(0, 6000);
  return [
    `[子Agent已结束] id=${entry.id} 任务=${entry.description} 状态=${entry.lastReason ?? "unknown"} 步数=${entry.steps}`,
    shown ? `其最终回复：\n${shown}` : "（无最终回复）",
  ].join("\n");
}

export type SubagentEntryStatus = "running" | "inactive" | "failed";

export type SubagentEntry = {
  id: string;
  parentSessionId: string;
  rootSessionId: string;
  description: string;
  mode: SubagentMode;
  child: Session;
  status: SubagentEntryStatus;
  /** True for continuable (background) entries — the listable kind. */
  background: boolean;
  inbox: string[];
  finalText?: string;
  lastReason?: string;
  steps: number;
  createdAt: number;
  depth: number;
  controller?: AbortController;
  suppressNotify?: boolean;
  /** Spawn parameters retained for reactivation runs. */
  spawn: {
    cfg: Config;
    parentSession: Session;
    host?: SubagentHost;
  };
};

export type SubagentRegistryOptions = {
  onSettled?: (entry: SubagentEntry) => void;
  onChildMessage?: (entry: SubagentEntry, message: string) => void;
  askApproval?: SubagentHost["askApproval"];
  /** Injectable runner (tests). Defaults to the real child loop. */
  run?: (params: SubagentRunParams) => Promise<SubagentRunResult>;
};

/**
 * Persistent registry of continuable sub-agents, owned by the
 * top-level session host (LiveSession) or a bare AgentLoop.
 * Adjacency is enforced here: a caller may message/interrupt only
 * its direct children (any ancestor may interrupt), and a
 * continuable child may message its direct parent.
 */
export class SubagentRegistry {
  private entries = new Map<string, SubagentEntry>();

  constructor(private opts: SubagentRegistryOptions = {}) {}

  get(id: string): SubagentEntry | undefined {
    return this.entries.get(id);
  }

  /** Direct continuable children of `parentSessionId`, oldest first. */
  listFor(parentSessionId: string): SubagentEntry[] {
    return [...this.entries.values()]
      .filter((e) => e.background && e.parentSessionId === parentSessionId)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Pre-order descendants with their depth relative to the caller. */
  descendantsOf(
    callerSessionId: string,
  ): Array<{ entry: SubagentEntry; depth: number }> {
    const out: Array<{ entry: SubagentEntry; depth: number }> = [];
    const walk = (parentId: string, depth: number): void => {
      for (const e of this.listFor(parentId)) {
        out.push({ entry: e, depth });
        walk(e.id, depth + 1);
      }
    };
    walk(callerSessionId, 1);
    return out;
  }

  /** True when `ancestorId` is on entry's parent chain (or its parent). */
  isAncestor(ancestorId: string, entry: SubagentEntry): boolean {
    let cur: SubagentEntry | undefined = entry;
    while (cur) {
      if (cur.parentSessionId === ancestorId) return true;
      cur = this.entries.get(cur.parentSessionId);
    }
    return false;
  }

  /** Start a continuable child in the background; returns its entry. */
  startBackground(params: {
    cfg: Config;
    parentSession: Session;
    description: string;
    prompt: string;
    mode: SubagentMode;
    host?: SubagentHost;
    depth?: number;
  }): SubagentEntry {
    const { cfg, parentSession, description, mode } = params;
    const child = Session.create(cfg);
    if (mode === "fork")
      seedForkSession(child, parentSession.completedMessages());
    const host: SubagentHost = {
      ...params.host,
      askApproval: params.host?.askApproval ?? this.opts.askApproval,
      registry: this,
    };
    const entry: SubagentEntry = {
      id: child.id as string,
      parentSessionId: parentSession.id as string,
      rootSessionId: host.rootSessionId ?? (parentSession.id as string),
      description,
      mode,
      child,
      status: "running",
      background: true,
      inbox: [],
      steps: 0,
      createdAt: Date.now(),
      depth: (params.depth ?? 0) + 1,
      spawn: { cfg, parentSession, host },
    };
    this.entries.set(entry.id, entry);
    this.launch(entry, params.prompt);
    return entry;
  }

  private launch(entry: SubagentEntry, prompt: string): void {
    const controller = new AbortController();
    entry.controller = controller;
    entry.status = "running";
    const runner = this.opts.run ?? runSubagentRun;
    const { cfg, parentSession, host } = entry.spawn;
    void runner({
      cfg,
      parentSession,
      childSession: entry.child,
      description: entry.description,
      prompt,
      mode: entry.mode,
      signal: controller.signal,
      steering: () => entry.inbox.shift(),
      host,
      depth: entry.depth - 1,
      onProgress: (steps) => {
        entry.steps = steps;
      },
    })
      .then((res) => {
        entry.finalText = res.finalText;
        entry.lastReason = res.reason;
        entry.steps = res.steps;
        entry.status =
          res.reason === "completed" || res.reason === "aborted"
            ? "inactive"
            : "failed";
      })
      .catch((err) => {
        entry.status = "failed";
        entry.lastReason = "error";
        entry.finalText = (err as Error).message;
      })
      .finally(() => {
        entry.controller = undefined;
        if (entry.background && !entry.suppressNotify)
          this.opts.onSettled?.(entry);
      });
  }

  /**
   * Deliver a message: caller -> direct continuable child (steer
   * while running, reactivate when inactive), or continuable
   * child -> its direct parent. Never returns the target's reply.
   */
  sendMessage(
    callerSessionId: string,
    targetId: string,
    message: string,
  ): { ok: true } | { ok: false; error: string } {
    const entry = this.entries.get(targetId);
    if (entry && entry.parentSessionId === callerSessionId) {
      if (entry.status === "running") {
        entry.inbox.push(message);
      } else {
        this.launch(entry, message);
      }
      return { ok: true };
    }
    const callerEntry = this.entries.get(callerSessionId);
    if (
      callerEntry &&
      callerEntry.parentSessionId === targetId &&
      this.opts.onChildMessage
    ) {
      this.opts.onChildMessage(callerEntry, message);
      return { ok: true };
    }
    return {
      ok: false,
      error:
        callerEntry && callerEntry.parentSessionId === targetId
          ? `父会话 ${targetId} 不可用，消息未送达。`
          : `未知或不相邻的子 Agent ${targetId}，消息未送达。`,
    };
  }

  /**
   * Stop the target's current run (descendants keep running; queued
   * inbox messages stay). Ancestors only; unknown/finished targets
   * are accepted no-ops (DSH semantics).
   */
  interrupt(
    callerSessionId: string,
    targetId: string,
  ): { ok: true } | { ok: false; error: string } {
    if (targetId === callerSessionId) {
      return { ok: false, error: "不能中断自身。" };
    }
    const entry = this.entries.get(targetId);
    if (!entry) return { ok: true };
    if (!this.isAncestor(callerSessionId, entry)) {
      return { ok: false, error: `无权中断 ${targetId}：调用方不是其祖先。` };
    }
    entry.controller?.abort();
    return { ok: true };
  }

  /** Abort every running entry under a root session (parent cancel). */
  abortRoot(rootSessionId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.rootSessionId !== rootSessionId || entry.status !== "running")
        continue;
      entry.suppressNotify = true;
      entry.controller?.abort();
    }
  }
}
