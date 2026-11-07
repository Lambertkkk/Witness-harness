import { z, toJSONSchema } from "../core/zod.js";
import type { Config, ToolDef, ToolResult } from "../core/types.js";
import { finalizeResult } from "./helpers.js";

const searchSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(128)
    .describe(
      "搜索关键词（1–128 字符，支持 site: / -site: / lang: / after: 等运算符）",
    ),
  count: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("返回结果数，默认 8"),
  need_content: z.boolean().optional().describe("是否附带页面正文，默认 false"),
});

const fetchSchema = z.object({
  url: z.string().max(8192).describe("要抓取的 http(s) 页面 URL"),
});

type SearchResult = {
  title?: string;
  url?: string;
  snippet?: string;
  summary?: string;
  content?: string;
  site_name?: string | null;
  authority?: number;
  date?: string | null;
};

async function postJSON(
  cfg: Config,
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  const res = await fetch(`${cfg.baseURL}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try {
      msg =
        (JSON.parse(text) as { error?: { message?: string } }).error?.message ??
        msg;
    } catch {
      /* keep */
    }
    throw new Error(`DeepSeek ${path} HTTP ${res.status}: ${msg}`);
  }
  return text ? JSON.parse(text) : {};
}

export function buildWebTools(cfg: Config): ToolDef[] {
  const webSearch: ToolDef = {
    name: "web_search",
    label: "联网搜索",
    description:
      "用 DeepSeek 官方搜索 API 查实时信息（文档、最新版本、报错含义等）。" +
      "返回已按相关性重排的结果，含标题、URL、摘要与权威度。" +
      "查到关键页面后可再用 web_fetch 抓全文。",
    parameters: toJSONSchema(searchSchema),
    parallel: true,
    category: "network",
    async execute(args: unknown, ctx): Promise<ToolResult> {
      const a = searchSchema.parse(args);
      try {
        const r = (await postJSON(
          cfg,
          "/v1/tools/search",
          {
            query: a.query,
            count: a.count ?? 8,
            need_content: a.need_content ?? false,
          },
          ctx.signal,
        )) as { results?: SearchResult[] };
        const items = r.results ?? [];
        if (!items.length) return { content: `搜索「${a.query}」无结果。` };
        const lines = items.map((it, i) => {
          const parts = [
            `${i + 1}. ${it.title ?? "(无标题)"}`,
            `   ${it.url ?? ""}`,
            it.summary
              ? `   摘要：${it.summary}`
              : it.snippet
                ? `   ${it.snippet}`
                : "",
            it.authority !== undefined
              ? `   权威度：${it.authority}/4${it.date ? ` · ${it.date}` : ""}`
              : "",
          ].filter(Boolean);
          return parts.join("\n");
        });
        return finalizeResult(
          `搜索「${a.query}」返回 ${items.length} 条：\n\n${lines.join("\n\n")}`,
          cfg,
          false,
          "search",
        );
      } catch (e) {
        return {
          content: `联网搜索失败：${(e as Error).message}`,
          isError: true,
        };
      }
    },
  };

  const webFetch: ToolDef = {
    name: "web_fetch",
    label: "抓取网页",
    description:
      "抓取单个 http(s) 页面并返回 Markdown 正文。" +
      "用于读取 web_search 找到的文档/文章全文。" +
      "目标站点不可访问或拒绝时会返回明确错误。",
    parameters: toJSONSchema(fetchSchema),
    parallel: true,
    category: "network",
    async execute(args: unknown, ctx): Promise<ToolResult> {
      const a = fetchSchema.parse(args);
      try {
        const r = (await postJSON(
          cfg,
          "/v1/tools/fetch",
          { url: a.url },
          ctx.signal,
        )) as { title?: string; content?: string };
        const body = `# ${r.title ?? "(无标题)"}\n\n来源：${a.url}\n\n${r.content ?? "(无内容)"}`;
        return finalizeResult(body, cfg, false, "fetch");
      } catch (e) {
        return {
          content: `抓取网页失败：${(e as Error).message}`,
          isError: true,
        };
      }
    },
  };

  return [webSearch, webFetch];
}
