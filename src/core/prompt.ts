import { readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./types.js";

/** Ordered sections. Runtime-variable content always goes at the END so the
 * stable prefix stays KV-cache friendly (ADR 0001 / P3). */
export type PromptSection = { order: number; name: string; text: string };

export function loadInstructions(cfg: Config): string {
  const parts: string[] = [];
  let used = 0;
  for (const name of cfg.instructionFiles) {
    const file = join(cfg.cwd, name);
    if (!existsSync(file)) continue;
    if (statSync(file).size > cfg.instructionMaxBytes) {
      parts.push(`[${name} 超过大小上限，已跳过]`);
      continue;
    }
    const text = readFileSync(file, "utf8").trim();
    if (!text) continue;
    if (used + text.length > cfg.instructionMaxBytes) {
      parts.push(`[${name} 因总大小上限被截断]`);
      break;
    }
    used += text.length;
    parts.push(
      `以下是项目根目录 ${name} 的内容，请遵守其中的约定：\n\n${text}`,
    );
  }
  return parts.join("\n\n");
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

  const rules = [
    "## 工作约束",
    "- 修改任何已存在的文件前，必须先 read_file 读过它。",
    "- edit_file 的 old_string 必须精确且唯一；不唯一时提供更长的上下文。",
    "- 优先使用 read_file / glob / grep / list_dir，而不是 bash cat / find / rg / ls。",
    "- 工具结果可能被截断或落盘；需要完整内容时用 read_file 分段读取。",
    "- 敏感命令会先向用户确认；被拒绝时换一种做法，不要反复重试同一条命令。",
    "- 任务超过 3 步时用 todo_write 维护清单，并及时更新状态。",
    "- 遇到不确定的库版本、API、报错含义时，用 web_search / web_fetch 查证，不要凭记忆猜。",
    "- 完成后简要说明改了什么、验证结果是什么。",
  ].join("\n");

  const toolList = tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");

  const env = [
    "## 运行环境",
    `- 工作目录：${cfg.cwd}`,
    `- 工作区根：${cfg.workspaceRoot}`,
    `- 权限模式：${cfg.permissionMode}`,
    `- 模型：${cfg.model}（上下文 ${cfg.contextWindow} tokens）`,
    `- 平台：${process.platform}`,
  ].join("\n");

  const instructions = loadInstructions(cfg);
  const instructionSection = instructions
    ? `\n\n## 项目约定（压缩后会重新注入，请始终遵守）\n${instructions}`
    : "";

  const sections: PromptSection[] = [
    { order: -1000, name: "identity", text: identity },
    { order: 0, name: "tools", text: `## 可用工具\n${toolList}` },
    { order: 100, name: "style", text: style },
    { order: 200, name: "rules", text: rules },
    { order: 300, name: "instructions", text: instructionSection },
    // Runtime-variable content last, so the stable prefix is cacheable.
    { order: 10200, name: "environment", text: env },
  ];

  return sections
    .sort((a, b) => a.order - b.order)
    .map((s) => s.text)
    .filter(Boolean)
    .join("\n\n");
}
