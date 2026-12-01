/**
 * Slash command registry and prefix/Tab completion helpers.
 */

export type SlashCommandSpec = {
  /** Leading-slash command name used for prefix matching (e.g. "/model"). */
  name: string;
  /** Display signature shown in completion popup and /help. */
  usage: string;
  /** Concise description shown next to the command. */
  hint: string;
  /** Whether the command expects arguments after a trailing space. */
  hasArgs?: boolean;
};

export const SLASH_COMMANDS: SlashCommandSpec[] = [
  {
    name: "/model",
    usage: "/model [id|add|rm]",
    hint: "选择或配置模型（支持自定义 OpenAI 兼容接口）",
    hasArgs: true,
  },
  {
    name: "/models",
    usage: "/models",
    hint: "从服务端刷新可用模型列表",
  },
  {
    name: "/config",
    usage: "/config",
    hint: "运行模型与 API Key 配置向导",
  },
  {
    name: "/compact",
    usage: "/compact [focus]",
    hint: "手动压缩早期对话为结构化摘要",
    hasArgs: true,
  },
  {
    name: "/think",
    usage: "/think [on|off|auto]",
    hint: "切换 thinking（on / off / auto）",
    hasArgs: true,
  },
  {
    name: "/sandbox",
    usage: "/sandbox [on|off|ro]",
    hint: "切换沙箱模式（on=工作区沙箱 / off=关闭沙箱全权限 / ro=只读）",
    hasArgs: true,
  },
  {
    name: "/full-access",
    usage: "/full-access",
    hint: "切换为完全权限模式（关闭沙箱且全部权限自动通过）",
  },
  {
    name: "/yolo",
    usage: "/yolo",
    hint: "同 /full-access（完全权限模式）",
  },
  {
    name: "/fold",
    usage: "/fold [n|off]",
    hint: "思考链自动折叠行数（默认 6，off 关闭）",
    hasArgs: true,
  },
  {
    name: "/status",
    usage: "/status",
    hint: "当前状态",
  },
  {
    name: "/skill",
    usage: "/skill [name]",
    hint: "查看/激活 skill",
    hasArgs: true,
  },
  {
    name: "/mcp",
    usage: "/mcp",
    hint: "MCP server 状态",
  },
  {
    name: "/memory",
    usage: "/memory",
    hint: "查看生效的长期记忆",
  },
  {
    name: "/remember",
    usage: "/remember [g|p] 文本",
    hint: "写入记忆（需确认；g=全局 p=项目）",
    hasArgs: true,
  },
  {
    name: "/attach",
    usage: "/attach [clear]",
    hint: "查看/清空待发送附件",
    hasArgs: true,
  },
  {
    name: "/undo",
    usage: "/undo",
    hint: "撤销上一轮：对话与工作区一起回滚",
  },
  {
    name: "/retry",
    usage: "/retry",
    hint: "重试上一次失败的指令",
  },
  {
    name: "/new",
    usage: "/new",
    hint: "新会话",
  },
  {
    name: "/sessions",
    usage: "/sessions",
    hint: "查看历史会话列表",
  },
  {
    name: "/session",
    usage: "/session <序号|ID>",
    hint: "切换到指定历史会话",
    hasArgs: true,
  },
  {
    name: "/resume",
    usage: "/resume <序号|ID>",
    hint: "切换到指定历史会话（同 /session）",
    hasArgs: true,
  },
  {
    name: "/cleanup",
    usage: "/cleanup",
    hint: "清理旧会话",
  },
  {
    name: "/help",
    usage: "/help",
    hint: "显示帮助",
  },
  {
    name: "/exit",
    usage: "/exit",
    hint: "退出",
  },
  {
    name: "/quit",
    usage: "/quit",
    hint: "退出（同 /exit）",
  },
];

/** Match slash commands by leading-letter / prefix while typing the command token. */
export function matchSlashCommands(line: string): SlashCommandSpec[] {
  if (!line.startsWith("/") || /\s/.test(line)) return [];
  const q = line.toLowerCase();
  return SLASH_COMMANDS.filter((c) => c.name.toLowerCase().startsWith(q));
}

/** Longest common prefix across non-empty strings. */
export function longestCommonPrefix(items: string[]): string {
  if (!items.length) return "";
  let prefix = items[0]!;
  for (let i = 1; i < items.length; i++) {
    const s = items[i]!;
    let j = 0;
    while (j < prefix.length && j < s.length && prefix[j] === s[j]) j++;
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

/**
 * Compute the next input buffer on Tab press.
 * - If not explicitly navigated and multiple matches share a longer common prefix,
 *   expand to that common prefix first so `/se` -> `/session` keeps `/sessions` reachable.
 * - Otherwise complete the highlighted command (adding a trailing space for arg commands
 *   unless another matched command starts with the same name).
 */
export function resolveTabCompletion(
  line: string,
  matches: SlashCommandSpec[],
  selected: number,
  navigated: boolean,
): { nextLine: string; keepOpen: boolean } | null {
  if (!matches.length) return null;
  if (!navigated && matches.length > 1) {
    const lcp = longestCommonPrefix(matches.map((m) => m.name));
    if (lcp.length > line.length) {
      return { nextLine: lcp, keepOpen: true };
    }
  }
  const idx = Math.max(0, Math.min(selected, matches.length - 1));
  const item = matches[idx]!;
  const hasLongerSibling = matches.some(
    (m) => m.name !== item.name && m.name.startsWith(item.name),
  );
  if (hasLongerSibling) {
    return { nextLine: item.name, keepOpen: true };
  }
  return {
    nextLine: item.hasArgs ? `${item.name} ` : item.name,
    keepOpen: false,
  };
}

/** Slice matched commands into a scrollable window centered around `selected`. */
export function windowCompletions<T>(
  items: T[],
  selected: number,
  maxVisible = 8,
): { visible: T[]; selectedInWindow: number; start: number } {
  if (items.length <= maxVisible) {
    const clamped = Math.max(0, Math.min(selected, Math.max(0, items.length - 1)));
    return { visible: items, selectedInWindow: clamped, start: 0 };
  }
  const clamped = Math.max(0, Math.min(selected, items.length - 1));
  let start = Math.max(0, clamped - Math.floor(maxVisible / 2));
  if (start + maxVisible > items.length) start = items.length - maxVisible;
  return {
    visible: items.slice(start, start + maxVisible),
    selectedInWindow: clamped - start,
    start,
  };
}
