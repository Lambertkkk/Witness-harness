/**
 * ADR 0015 — `explore` tool: dispatch a read-only sub-agent.
 *
 * The MAIN agent calls this exactly like a normal tool and blocks on the
 * result. Internally a child AgentLoop burns its own context on dozens of
 * Grep/Read calls, then hands back one compact structured report.
 */
import { z, toJSONSchema } from "../core/zod.js";
import {
  runExploreSubagent,
  formatReportForParent,
  failedReport,
  runSubagentRun,
  resolveSubagentMaxDepth,
  SUBAGENT_MAX_STEPS,
  SUBAGENT_RESULT_MAX_CHARS,
  type SubagentHost,
} from "../core/subagent.js";
import { finalizeResult } from "./helpers.js";
import type { Session } from "../core/session.js";
import type {
  Config,
  ToolDef,
  ToolContext,
  ToolResult,
} from "../core/types.js";

const exploreSchema = z.object({
  objective: z
    .string()
    .min(8)
    .describe(
      "要调研的问题，写成一句明确的目标。" +
        "例如「找出 src 下所有会触发 403 的请求路径，并定位各自的鉴权判断」。",
    ),
  hints: z
    .string()
    .optional()
    .describe("可选的检索线索，例如相关目录、关键词、已知报错原文。"),
});

function depthExceededResult(
  tool: string,
  cfg: Config,
  host?: SubagentHost,
): ToolResult | null {
  const maxDepth = host?.maxDepth ?? resolveSubagentMaxDepth(cfg);
  const depth = host?.depth ?? 0;
  if (depth < maxDepth) return null;
  return {
    content:
      `Error: ${tool} 已达委派深度上限（当前深度 ${depth}，上限 ${maxDepth}）。` +
      "子 Agent 不能再向下委派；请自己完成这一步，或把任务交回父 Agent。",
    isError: true,
  };
}

export function buildExploreSubagentTool(
  cfg: Config,
  parentSession: Session,
  host?: SubagentHost,
): ToolDef {
  return {
    name: "explore",
    label: "委派探索",
    description:
      "把一个**读取密集、范围不确定**的调研任务委派给只读子 Agent。" +
      "子 Agent 在自己的独立上下文里搜/读大量文件，只回一份结构化摘要（结论/证据/下一步），" +
      "不会污染你的上下文。适合「在仓库里找出为什么 X 会发生」这类探索。" +
      "子 Agent **没有写权限**，不能改文件；需要改动请你自己动手。" +
      `单个子 Agent 最多 ${SUBAGENT_MAX_STEPS} 步。`,
    parameters: toJSONSchema(exploreSchema),
    // ADR 0033: allow parallel exploration subagents (batch-grouped by loop)
    parallel: true,
    category: "read",
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const exceeded = depthExceededResult("explore", cfg, host);
      if (exceeded) return exceeded;
      const a = exploreSchema.parse(args);
      const objective = a.hints
        ? `${a.objective}\n\n参考线索：${a.hints}`
        : a.objective;

      let filesRead = 0;
      let steps = 0;
      try {
        const report = await runExploreSubagent({
          cfg,
          parentSession,
          objective,
          signal: ctx.signal,
          host,
          onProgress: (f, s) => {
            filesRead = f;
            steps = s;
            ctx.emitEvent?.({
              type: "subagent_progress",
              objective: a.objective,
              filesRead: f,
              steps: s,
            });
          },
        });
        ctx.emitEvent?.({
          type: "subagent_done",
          objective: a.objective,
          answer: report.answer,
          filesRead: report.filesRead,
          steps: report.steps,
          ok: true,
        });
        return {
          content: formatReportForParent(report),
          details: {
            subagentSession: report.sessionFile,
            filesRead: report.filesRead,
            steps: report.steps,
            // ADR 0028: let the parent fold the child's spend into its tracker,
            // otherwise /status under-reported every exploration.
            ...(report.usage ? { subagentUsage: report.usage } : {}),
          },
        };
      } catch (err) {
        ctx.emitEvent?.({
          type: "subagent_done",
          objective: a.objective,
          answer: (err as Error).message,
          filesRead,
          steps,
          ok: false,
        });
        return failedReport(err);
      }
    },
  };
}

/* ===================================================================
 * General subagent delegation + continuable controls (ADR 0050,
 * DSH-style). One `subagent` tool (spawn=foreground/background is
 * chosen per call) plus send_message / interrupt_agent /
 * list_agents for continuable children.
 * ================================================================= */

const subagentSchema = z.object({
  description: z
    .string()
    .min(1)
    .describe("3-10 字的短描述，仅用于展示，例如「调研鉴权失败原因」。"),
  prompt: z
    .string()
    .min(1)
    .describe(
      "交给子 Agent 的完整任务。spawn 模式下子 Agent 看不到本对话，" +
        "把背景、约束、验收标准都写全；fork 模式下它已继承已完成轮次，" +
        "只需说明新增的要求。",
    ),
  mode: z
    .enum(["spawn", "fork"])
    .optional()
    .describe(
      "spawn（默认）：全新空对话子 Agent，任务须自足；" +
        "fork：以父对话已完成轮次为起点（不含本轮正在进行的内容），" +
        "适合在本对话基础上做跟进分析/评审/续作。两者都继承同一工作目录与模型路由。",
    ),
  run_in_background: z
    .boolean()
    .optional()
    .describe(
      "true 时后台启动一个可持续子 Agent，立即返回其 id（之后用 send_message 继续、用 interrupt_agent 中断、用 list_agents 查看）；" +
        "子 Agent 结束或回复时父会话会收到通知。false（默认）前台等待并返回最终回复。" +
        "只有下一步动作依赖结果时才用前台。",
    ),
});

export function buildSubagentTool(
  cfg: Config,
  parentSession: Session,
  host?: SubagentHost,
): ToolDef {
  const maxDepth = host?.maxDepth ?? resolveSubagentMaxDepth(cfg);
  return {
    name: "subagent",
    label: "委派子 Agent",
    description:
      "把一个**独立、自足**的任务委派给子 Agent（它在自己的上下文里工作，中间步骤不进入你的上下文）。" +
      "适合：并行调研多个问题、把大块实现/分析外包出去、或 fork 本对话做跟进评审。" +
      "默认前台等待：你得到它的最终回复，而不是过程。相互独立的委派应在同一轮并行发起多个 subagent 调用；" +
      "不依赖结果的委派可用 run_in_background 后台运行，你继续工作，结束时父会话会收到结算通知。" +
      `委派深度上限 ${maxDepth}：子 Agent 不能再向下委派。子 Agent 与你共享工作区，` +
      "并行派发时给它们划分互不重叠的文件范围。",
    parameters: toJSONSchema(subagentSchema),
    parallel: true,
    category: "execute",
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const exceeded = depthExceededResult("subagent", cfg, host);
      if (exceeded) return exceeded;
      const a = subagentSchema.parse(args);
      const mode = a.mode ?? "spawn";
      const depth = host?.depth ?? 0;

      if (a.run_in_background) {
        const registry = host?.registry;
        if (!registry) {
          return {
            content:
              "Error: 后台子 Agent 需要宿主注册表，当前会话未提供，无法启动后台委派。" +
              "请改用前台（run_in_background 省略）。",
            isError: true,
          };
        }
        const entry = registry.startBackground({
          cfg,
          parentSession,
          description: a.description,
          prompt: a.prompt,
          mode,
          host,
          depth,
        });
        ctx.emitEvent?.({
          type: "subagent_start",
          subagentId: entry.id,
          description: a.description,
          mode,
          background: true,
        });
        return {
          content: `started subagent ${entry.id}`,
          details: {
            subagentId: entry.id,
            subagentSession: entry.child.file,
            mode,
          },
        };
      }

      let steps = 0;
      try {
        // The child session is created inside the run; its id is
        // only known there — progress events carry the description.
        const result = await runSubagentRun({
          cfg,
          parentSession,
          description: a.description,
          prompt: a.prompt,
          mode,
          signal: ctx.signal,
          host,
          depth,
          onProgress: (s) => {
            steps = s;
          },
        });
        ctx.emitEvent?.({
          type: "subagent_settled",
          subagentId: result.sessionId,
          description: a.description,
          ok: result.reason === "completed",
          reason: result.reason,
          steps: result.steps,
        });
        const details = {
          subagentId: result.sessionId,
          subagentSession: result.sessionFile,
          steps: result.steps,
          mode,
          ...(result.usage ? { subagentUsage: result.usage } : {}),
        };
        if (result.reason !== "completed") {
          const partial = result.finalText.trim();
          return {
            content:
              `Error: subagent ${result.reason}` +
              (partial
                ? `\n（已保留的部分回复）\n${partial.slice(0, SUBAGENT_RESULT_MAX_CHARS)}`
                : ""),
            isError: true,
            details,
          };
        }
        const text = result.finalText.trim();
        if (text.length <= SUBAGENT_RESULT_MAX_CHARS)
          return { content: text, details };
        return {
          content:
            `${text.slice(0, SUBAGENT_RESULT_MAX_CHARS)}\n\n` +
            `… [子 Agent 回复过长，共 ${text.length} 字符，已截断；完整记录在子会话 ${result.sessionFile}] …`,
          details: { ...details, truncated: true, originalChars: text.length },
        };
      } catch (err) {
        ctx.emitEvent?.({
          type: "subagent_settled",
          subagentId: "",
          description: a.description,
          ok: false,
          reason: "error",
          steps,
        });
        return {
          content: `Error: subagent 启动失败：${(err as Error).message}`,
          isError: true,
        };
      }
    },
  };
}

const sendMessageSchema = z.object({
  agent_id: z
    .string()
    .min(1)
    .describe("目标子 Agent 的 id（来自 subagent 启动结果或 list_agents）。"),
  message: z.string().min(1).describe("要发送的消息。"),
});

const interruptAgentSchema = z.object({
  agent_id: z.string().min(1).describe("目标子 Agent 的 id。"),
});

const listAgentsSchema = z.object({
  scope: z
    .enum(["children", "descendants"])
    .optional()
    .describe(
      "children（默认）：直接子级；descendants：递归全部后代并标注 parent 与深度。",
    ),
});

/** Continuable controls: send_message / interrupt_agent / list_agents. */
export function buildSubagentControlTools(
  cfg: Config,
  parentSession: Session,
  host?: SubagentHost,
): ToolDef[] {
  const callerId = parentSession.id as string;
  const noRegistry = (tool: string): ToolResult => ({
    content: `Error: ${tool} 需要子 Agent 注册表，当前会话未提供。`,
    isError: true,
  });
  return [
    {
      name: "send_message",
      label: "给子 Agent 发消息",
      description:
        "向一个可继续子 Agent 发消息：运行中的子 Agent 在下一步边界收到（steering）；" +
        "已结束的子 Agent 会被重新激活并继续在其会话里工作。只返回送达确认，不返回回复——" +
        "子 Agent 的后续工作留在它自己的会话里，它想回复你时会用 send_message 向父级发消息。" +
        "接受后绝不要重发同一条消息。只能向自己的直接子级发消息；身为可继续子 Agent 时也可以向直接父级发消息。",
      parameters: toJSONSchema(sendMessageSchema),
      parallel: true,
      category: "state",
      async execute(args: unknown): Promise<ToolResult> {
        const a = sendMessageSchema.parse(args);
        const registry = host?.registry;
        if (!registry) return noRegistry("send_message");
        const r = registry.sendMessage(callerId, a.agent_id, a.message);
        if (!r.ok) return { content: `Error: ${r.error}`, isError: true };
        return { content: `message delivered to agent ${a.agent_id}` };
      },
    },
    {
      name: "interrupt_agent",
      label: "中断子 Agent",
      description:
        "停止目标子 Agent 的当前轮次（其后代继续运行，已排队消息保留，之后可用 send_message 恢复）。" +
        "只能中断自己的后代；中断已结束的 Agent 是无操作。",
      parameters: toJSONSchema(interruptAgentSchema),
      parallel: true,
      category: "state",
      async execute(args: unknown): Promise<ToolResult> {
        const a = interruptAgentSchema.parse(args);
        const registry = host?.registry;
        if (!registry) return noRegistry("interrupt_agent");
        const r = registry.interrupt(callerId, a.agent_id);
        if (!r.ok) return { content: `Error: ${r.error}`, isError: true };
        return { content: `interrupt requested for agent ${a.agent_id}` };
      },
    },
    {
      name: "list_agents",
      label: "查看子 Agent",
      description:
        "列出可继续子 Agent 及其状态（running=有轮次在跑，inactive=没有轮次在跑，不代表任务完成与否）。" +
        "每行：<id> [<status>] (mode) — <描述>。scope=descendants 时递归列出全部后代并标注 parent/depth。",
      parameters: toJSONSchema(listAgentsSchema),
      parallel: true,
      category: "read",
      async execute(args: unknown): Promise<ToolResult> {
        const a = listAgentsSchema.parse(args ?? {});
        const registry = host?.registry;
        if (!registry) return noRegistry("list_agents");
        const scope = a.scope ?? "children";
        const lines: string[] = [];
        if (scope === "descendants") {
          for (const { entry, depth } of registry.descendantsOf(callerId)) {
            lines.push(
              `${entry.id} [${entry.status}] (${entry.mode}) parent=${entry.parentSessionId} depth=${depth} — ${entry.description}`,
            );
          }
        } else {
          for (const entry of registry.listFor(callerId)) {
            lines.push(
              `${entry.id} [${entry.status}] (${entry.mode}) — ${entry.description}`,
            );
          }
        }
        return { content: lines.length ? lines.join("\n") : "(no subagents)" };
      },
    },
  ];
}
