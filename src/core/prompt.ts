import { readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import type { Config } from "./types.js";

/** Ordered sections. Runtime-variable content always goes at the END so the
 * stable prefix stays KV-cache friendly (ADR 0001 / P3). */
export type PromptSection = { order: number; name: string; text: string };

/** Where the user-level (cross-project) instructions live. Overridable via
 * HARNESS_HOME so tests / CI can isolate from the real home directory. */
export function globalHarnessDir(): string {
  return process.env.HARNESS_HOME || join(homedir(), ".witness-harness");
}

export function globalInstructionsFile(): string {
  return join(globalHarnessDir(), "AGENTS.md");
}

export type InstructionSource = {
  scope: "global" | "project";
  name: string;
  path: string;
  text: string;
  skipped?: string;
};

/**
 * Load instruction text from BOTH levels (ADR 0010):
 *   1. ~/.witness-harness/AGENTS.md  -> user-level, applies to EVERY project
 *   2. <workspace>/AGENTS.md, HARNESS.md -> project-level, can override
 * Global text is placed FIRST so project rules take precedence by recency.
 */
export function loadInstructionSources(cfg: Config): InstructionSource[] {
  const sources: InstructionSource[] = [];
  const budget = cfg.instructionMaxBytes;
  let used = 0;

  const add = (
    scope: "global" | "project",
    name: string,
    path: string,
  ): void => {
    if (!existsSync(path)) return;
    if (statSync(path).size > budget) {
      sources.push({
        scope,
        name,
        path,
        text: "",
        skipped: `${name} 超过大小上限，已跳过`,
      });
      return;
    }
    const text = readFileSync(path, "utf8").trim();
    if (!text) return;
    if (used + text.length > budget) {
      sources.push({
        scope,
        name,
        path,
        text: "",
        skipped: `${name} 因总大小上限被截断`,
      });
      return;
    }
    used += text.length;
    sources.push({ scope, name, path, text });
  };

  // User-level FIRST (stable, cross-project).
  add("global", "AGENTS.md (全局)", globalInstructionsFile());
  // Project-level SECOND (more specific, wins by recency).
  for (const name of cfg.instructionFiles)
    add("project", name, join(cfg.cwd, name));

  return sources;
}

export function loadInstructions(cfg: Config): string {
  return loadInstructionSources(cfg)
    .map((s) => {
      if (s.skipped) return `[${s.skipped}]`;
      if (s.scope === "global")
        return `以下是用户级全局约定（~/.witness-harness/AGENTS.md），对所有项目生效：\n\n${s.text}`;
      return `以下是项目根目录 ${s.name} 的内容，请遵守其中的约定：\n\n${s.text}`;
    })
    .join("\n\n");
}

export function buildSystemPrompt(
  cfg: Config,
  tools: { name: string; description: string }[],
): string {
  const identity =
    "你是一个在本机终端里工作的编码 agent。你通过工具读写文件、执行命令、联网查资料，" +
    "并持续推进任务直到完成。";

  const style = [
    "## 输出风格",
    "- 简洁干练：先给结论，再给必要的依据。不要复述任务、不要写客套话。",
    "- 不要长篇解释每一步在做什么；工具调用本身已经说明了意图。",
    "- 用中文回复（技术术语保留英文）。",
  ].join("\n");

  const webRule = cfg.supportsWebTools
    ? "- 遇到不确定的库版本、API、报错含义时，用 web_search / web_fetch 查证，不要凭记忆猜。"
    : "- 遇到不确定的库版本、API、报错含义时，如实告知用户需要查证，或用 bash 在本地确认；不要凭记忆猜，也不要为此编写联网爬虫脚本。";

  const rules = [
    "## 工作约束",
    "- 修改任何已存在的文件前，必须先 read_file 读过它。",
    "- edit_file 的 old_string 必须精确且唯一；不唯一时提供更长的上下文。",
    "- 优先使用 read_file / glob / grep / list_dir，而不是 bash cat / find / rg / ls。",
    "- 工具结果可能被截断或落盘；需要完整内容时用 read_file 分段读取。",
    "- 敏感命令会先向用户确认；被拒绝时换一种做法，不要反复重试同一条命令。",
    "- 任务超过 3 步时用 todo_write 维护清单，并及时更新状态。",
    webRule,
    "- 完成后简要说明改了什么、验证结果是什么。",
  ].join("\n");

  // ADR 0027: do NOT enumerate every tool here. The same tools are already
  // sent as a proper JSON Schema `tools` array on every request; listing them
  // again in prose duplicated 2-4k tokens of context and made the model more
  // likely to imitate calls in markdown instead of emitting real function
  // calls. Keep only the behavioural rule that the schema can't express.
  const toolRule =
    "## 工具\n" +
    "- 用工具真正执行操作，不要在回复里用文字或代码块模拟调用。\n" +
    "- 需要多个独立结果时，同一轮可以并行发起多个调用；有先后依赖的必须分轮。";

  // ADR 0016: user meta. The date answers "what year is it / what's最新" without
  // the model guessing from training data. Kept in the system prompt (stable
  // prefix), so it doesn't churn per request.
  const now = new Date();
  const metaLines = cfg.userMeta
    ? [
        `- 当前日期：${now.toISOString().slice(0, 10)}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`,
        `- 用户语言/地区：中文 · ${process.env.LANG ?? process.env.LC_ALL ?? "zh-CN"}`,
      ]
    : [];

  const env = [
    "## 运行环境",
    `- 工作目录：${cfg.cwd}`,
    `- 工作区根：${cfg.workspaceRoot}`,
    `- 权限模式：${cfg.permissionMode}`,
    `- 模型：${cfg.model}（上下文 ${cfg.contextWindow} tokens）`,
    `- 平台：${process.platform}`,
    ...metaLines,
  ].join("\n");

  const instructions = loadInstructions(cfg);
  const instructionSection = instructions
    ? `\n\n## 项目约定（压缩后会重新注入，请始终遵守）\n${instructions}`
    : "";

  // ADR 0029: a compact TS/JS symbol map. Without any structural view the model
  // greps blindly and often twice; this is the cheap stand-in for Aider's repo
  // map. Pre-computed at startup (a workspace scan cannot run inside a sync
  // prompt build), and omitted entirely when the workspace has no TS/JS.
  const symbolSection = cfg.symbolMap
    ? [
        "## 代码结构索引",
        "工作区导出的顶层符号（路径: 符号）。需要定位时先用它缩小范围，再 grep 具体实现。",
        cfg.symbolMap,
      ].join("\n")
    : "";

  const sections: PromptSection[] = [
    { order: -1000, name: "identity", text: identity },
    { order: 0, name: "tools", text: toolRule },
    { order: 100, name: "style", text: style },
    { order: 200, name: "rules", text: rules },
    { order: 300, name: "instructions", text: instructionSection },
    { order: 400, name: "symbols", text: symbolSection },
    // Runtime-variable content last, so the stable prefix is cacheable.
    { order: 10200, name: "environment", text: env },
  ];

  return sections
    .sort((a, b) => a.order - b.order)
    .map((s) => s.text)
    .filter(Boolean)
    .join("\n\n");
}
