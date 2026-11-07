import { z, toJSONSchema } from "../core/zod.js";
import type { ToolDef } from "../core/types.js";

const todoItemSchema = z.object({
  content: z.string().describe("任务描述"),
  status: z.enum(["pending", "in_progress", "completed"]).describe("状态"),
});

const todoSchema = z.object({
  todos: z
    .array(todoItemSchema)
    .describe("完整的任务列表（每次传入全量，替换旧列表）"),
});

/**
 * Cheapest way to improve long-task behaviour: let the model maintain its own
 * plan. The list is emitted as a stream event so the TUI can render a panel.
 */
export function buildTodoTool(
  onTodos?: (todos: { content: string; status: string }[]) => void,
): ToolDef {
  return {
    name: "todo_write",
    label: "任务清单",
    description:
      "维护一份任务清单来跟踪多步工作的进度。" +
      "每次传入完整列表替换旧列表；开始做某项时标 in_progress，做完标 completed。" +
      "长任务（>3 步）建议一开始就建立清单。",
    parameters: toJSONSchema(todoSchema),
    parallel: false,
    category: "state",
    execute(args: unknown) {
      const a = todoSchema.parse(args);
      onTodos?.(a.todos);
      const counts = {
        pending: a.todos.filter((t) => t.status === "pending").length,
        in_progress: a.todos.filter((t) => t.status === "in_progress").length,
        completed: a.todos.filter((t) => t.status === "completed").length,
      };
      const lines = a.todos.map(
        (t, i) =>
          `${i + 1}. [${t.status === "completed" ? "x" : t.status === "in_progress" ? "~" : " "}] ${t.content}`,
      );
      return {
        content: `任务清单已更新（${counts.pending} 待办 / ${counts.in_progress} 进行中 / ${counts.completed} 完成）\n${lines.join("\n")}`,
        details: { counts },
      };
    },
  };
}
