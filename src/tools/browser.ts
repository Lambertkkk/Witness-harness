import { z, toJSONSchema } from "../core/zod.js";
import type { ToolDef, ToolResult } from "../core/types.js";

/**
 * Browser control channel: implemented by the desktop session, which
 * forwards ops to the embedded browser view in the Electron main
 * process and resolves with its result. Absent outside the desktop
 * (CLI/TUI runs get no browser tools at all).
 */
export type BrowserControlFn = (
  op: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

const navigateSchema = z.object({
  url: z.string().describe("目标网址；不带 https:// 也可，如 example.com"),
});
const historySchema = z.object({
  action: z.enum(["back", "forward", "reload", "stop"]).describe("历史/加载动作"),
});
const evalSchema = z.object({
  code: z.string().describe("在页面上下文执行的 JavaScript 表达式或语句"),
});
const emptySchema = z.object({});

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function errorOf(result: unknown): string | undefined {
  const rec = asRecord(result);
  if (rec && typeof rec["error"] === "string" && rec["error"]) return rec["error"];
  return undefined;
}

function stateText(result: unknown): string {
  const rec = asRecord(result);
  const url = typeof rec?.["url"] === "string" ? rec["url"] : "";
  const title = typeof rec?.["title"] === "string" ? rec["title"] : "";
  return `当前页面：${title || "(无标题)"}\n${url}`;
}

export function buildBrowserTools(control: BrowserControlFn): ToolDef[] {
  if (!control) return [];
  const tools: ToolDef[] = [
    {
      name: "browser_navigate",
      label: "浏览器导航",
      description:
        "在 Witness 内置浏览器中打开网址（桌面端会弹出浏览器面板）。" +
        "导航完成后返回页面标题与地址；接着用 browser_snapshot 读取正文与可交互元素。",
      parameters: toJSONSchema(navigateSchema),
      parallel: false,
      category: "read",
      async execute(args: unknown): Promise<ToolResult> {
        const a = navigateSchema.parse(args);
        try {
          const result = await control("navigate", { url: a.url });
          const err = errorOf(result);
          if (err) return { content: `浏览器导航失败：${err}`, isError: true };
          return { content: stateText(result) };
        } catch (e) {
          return {
            content: `浏览器导航失败：${String((e as Error)?.message ?? e)}`,
            isError: true,
          };
        }
      },
    },
    {
      name: "browser_snapshot",
      label: "页面快照",
      description:
        "读取内置浏览器当前页面的标题、正文文本与可交互元素清单（编号、标签、文本、链接），" +
        "供后续 browser_eval 按编号点击/填表。",
      parameters: toJSONSchema(emptySchema),
      parallel: false,
      category: "read",
      async execute(): Promise<ToolResult> {
        let result: unknown;
        try {
          result = await control("snapshot");
        } catch (e) {
          return { content: `页面快照失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
        const err = errorOf(result);
        if (err) return { content: `页面快照失败：${err}`, isError: true };
        const rec = asRecord(result);
        const text = typeof rec?.["text"] === "string" ? rec["text"] : "";
        const elements = Array.isArray(rec?.["elements"]) ? rec["elements"] : [];
        const lines = elements.slice(0, 80).map((el) => {
          const e = asRecord(el);
          const label = [e?.["text"], e?.["href"] ? `href=${String(e["href"])}` : ""]
            .filter(Boolean)
            .join(" ");
          return `- [${String(e?.["i"] ?? "?")}] <${String(e?.["tag"] ?? "?")}> ${label}`.trim();
        });
        return {
          content:
            `${stateText(result)}\n\n正文：\n${text.slice(0, 6000)}\n\n可交互元素：\n${lines.join("\n") || "(无)"}`,
        };
      },
    },
    {
      name: "browser_eval",
      label: "页面脚本",
      description:
        "在内置浏览器页面上下文执行 JavaScript 并返回结果（限页面内操作：点按、填表、读取 DOM 等）。" +
        "代码在网页沙箱中运行，不能访问本机文件系统。",
      parameters: toJSONSchema(evalSchema),
      parallel: false,
      category: "execute",
      async execute(args: unknown): Promise<ToolResult> {
        const a = evalSchema.parse(args);
        try {
          const result = await control("eval", { code: a.code });
          const err = errorOf(result);
          if (err) return { content: `页面脚本执行失败：${err}`, isError: true };
          const rec = asRecord(result);
          const value = rec?.["result"];
          const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
          return { content: (text ?? "").slice(0, 8000) || "(无返回值)" };
        } catch (e) {
          return {
            content: `页面脚本执行失败：${String((e as Error)?.message ?? e)}`,
            isError: true,
          };
        }
      },
    },
    {
      name: "browser_screenshot",
      label: "浏览器截图",
      description: "截取内置浏览器当前页面并保存为 PNG 文件，返回保存路径。",
      parameters: toJSONSchema(emptySchema),
      parallel: false,
      category: "read",
      async execute(): Promise<ToolResult> {
        let result: unknown;
        try {
          result = await control("screenshot");
        } catch (e) {
          return { content: `截图失败：${String((e as Error)?.message ?? e)}`, isError: true };
        }
        const err = errorOf(result);
        if (err) return { content: `截图失败：${err}`, isError: true };
        const rec = asRecord(result);
        const p = typeof rec?.["path"] === "string" ? rec["path"] : "";
        return { content: `截图已保存到 ${p}` };
      },
    },
    {
      name: "browser_history",
      label: "浏览器历史",
      description: "内置浏览器的后退、前进、刷新或停止加载。",
      parameters: toJSONSchema(historySchema),
      parallel: false,
      category: "read",
      async execute(args: unknown): Promise<ToolResult> {
        const a = historySchema.parse(args);
        try {
          const result = await control(a.action);
          const err = errorOf(result);
          if (err) return { content: `浏览器操作失败：${err}`, isError: true };
          return { content: stateText(result) };
        } catch (e) {
          return {
            content: `浏览器操作失败：${String((e as Error)?.message ?? e)}`,
            isError: true,
          };
        }
      },
    },
  ];
  return tools;
}
