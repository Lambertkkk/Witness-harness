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
import { AgentLoop } from "./loop.js";
import type { UsageStats } from "./usage.js";
import { Session } from "./session.js";
import { buildExploreTools } from "../tools/index.js";
import type { Config, ToolResult } from "./types.js";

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

  const loop = new AgentLoop(
    cfg,
    child,
    [],
    [buildChildPrompt(objective)],
    {
      allowSubagent: false,
      tools: buildExploreTools(cfg),
      maxSteps: SUBAGENT_MAX_STEPS,
      allowAutoContinue: false,
    },
  );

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

  // Collect the child's final assistant text (its last non-tool message).
  const finalText =
    child
      .deriveMessages()
      .filter((m) => m.role === "assistant" && typeof m.content === "string")
      .map((m) => m.content as string)
      .filter((t) => t.trim())
      .at(-1) ?? "";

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
