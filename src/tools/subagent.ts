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
  SUBAGENT_MAX_STEPS,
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

export function buildExploreSubagentTool(
  cfg: Config,
  parentSession: Session,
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
    // Serialize: sub-agents are heavy and their progress lines would interleave.
    parallel: false,
    category: "read",
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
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
