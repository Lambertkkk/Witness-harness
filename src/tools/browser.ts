import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z, toJSONSchema } from "../core/zod.js";
import type { ToolContext, ToolDef, ToolResult } from "../core/types.js";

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

/**
 * Approval gate for the two browser tools that can reach beyond the
 * page being viewed. The embedded browser shares the default session
 * (cookies/logins), so `browser_eval` runs script in logged-in pages
 * and navigation can reach local files / intranet hosts — both need
 * the same explicit confirmation other execute-class tools get.
 * Plain public-https navigation and page reads stay prompt-free.
 */
async function gate(
  ctx: ToolContext,
  reason: string,
  scope?: string,
): Promise<ToolResult | null> {
  if (!ctx || typeof ctx.askApproval !== "function") {
    return { content: "浏览器工具缺少审批上下文，已拒绝该操作", isError: true };
  }
  if (ctx.permissionMode === "danger-full-access") return null;
  const ans = await ctx.askApproval(reason, scope ? { scope } : undefined);
  if (ans.decision !== "accept" && ans.decision !== "accept_session") {
    const fb = (ans as { feedback?: string }).feedback;
    return {
      content: `用户拒绝了该操作${fb ? `：${fb}` : ""}`.trim(),
      isError: true,
    };
  }
  return null;
}

/** Parse IPv4 in inet_aton loose forms (dotted, short, integer,
 *  hex, octal) into a 32-bit address; null when not numeric. */
function parseLooseIpv4(host: string): number | null {
  const parts = host.split(".");
  if (parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!p) return null;
    let n: number;
    if (/^0x[0-9a-f]+$/i.test(p)) n = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p) && p.length > 1) n = parseInt(p, 8);
    else if (/^\d+$/.test(p)) n = parseInt(p, 10);
    else return null;
    if (!Number.isFinite(n) || n < 0) return null;
    nums.push(n);
  }
  const maxLast = [0xffffffff, 0xffffff, 0xffff, 0xff][nums.length - 1];
  if (nums[nums.length - 1]! > maxLast) return null;
  for (let i = 0; i < nums.length - 1; i++) if (nums[i]! > 255) return null;
  let addr = nums[nums.length - 1]!;
  for (let i = 0; i < nums.length - 1; i++) addr += nums[i]! * 256 ** (3 - i);
  return addr >>> 0;
}

function isPrivateIpv4(addr: number): boolean {
  const a = (addr >>> 24) & 0xff;
  const b = (addr >>> 16) & 0xff;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** file: URLs and loopback/private/link-local hosts need approval. */
function sensitiveNavigateTarget(rawUrl: string): { kind: "file" | "private"; host: string } | null {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(rawUrl.trim())
    ? rawUrl.trim()
    : `https://${rawUrl.trim()}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return { kind: "private", host: "" }; // unparseable: err on the approval side
  }
  if (u.protocol === "file:") return { kind: "file", host: "" };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const ip = parseLooseIpv4(host);
  if (ip !== null) {
    return isPrivateIpv4(ip) ? { kind: "private", host } : null;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1"
  ) {
    return { kind: "private", host };
  }
  return null;
}

function isPrivateIp(addr: string): boolean {
  const v4 = parseLooseIpv4(addr);
  if (v4 !== null) return isPrivateIpv4(v4);
  const a = addr.toLowerCase();
  if (a === "::1" || a === "::") return true;
  if (/^f[cd][0-9a-f]{2}:/.test(a)) return true; // fc00::/7 unique-local
  if (/^fe[89ab][0-9a-f]:/.test(a)) return true; // fe80::/10 link-local
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) {
    const ip = parseLooseIpv4(mapped[1]!);
    return ip !== null && isPrivateIpv4(ip);
  }
  return false;
}

/**
 * DNS-rebinding mitigation at the tool layer: a public-looking
 * hostname that resolves to a loopback/private address is gated
 * exactly like a literal private host. This cannot fully close the
 * TOCTOU window (Chromium re-resolves on navigation), but it stops
 * the straightforward "evil.example → 127.0.0.1" first-resolution
 * attack. Lookup failure/timeout proceeds ungated — the navigation
 * itself will fail in the browser, and gating typos offline would
 * be pure friction.
 */
async function resolvesToPrivateHost(rawUrl: string): Promise<string | null> {
  let u: URL;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(rawUrl.trim())
      ? rawUrl.trim()
      : `https://${rawUrl.trim()}`;
    u = new URL(withScheme);
  } catch {
    return null; // sync check already classified unparseable URLs
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host || parseLooseIpv4(host) !== null) return null;
  if (host.includes(":")) return isPrivateIp(host) ? host : null; // IPv6 literal
  try {
    const rows = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_res, rej) => setTimeout(() => rej(new Error("dns timeout")), 1500)),
    ]);
    for (const r of rows) {
      if (isPrivateIp(r.address)) return host;
    }
  } catch {
    return null;
  }
  return null;
}

function stateText(result: unknown): string {
  const rec = asRecord(result);
  const url = typeof rec?.["url"] === "string" ? rec["url"] : "";
  const title = typeof rec?.["title"] === "string" ? rec["title"] : "";
  return `当前页面：${title || "(无标题)"}\n${url}`;
}

export function buildBrowserTools(
  control: BrowserControlFn,
  opts: { workspaceRoot?: string; extraReadRoots?: string[] } = {},
): ToolDef[] {
  const fileRoots = [opts.workspaceRoot, ...(opts.extraReadRoots ?? [])].filter(
    (r): r is string => typeof r === "string" && r.length > 0,
  );
  const fileUrlAllowed = (rawUrl: string): boolean => {
    if (!fileRoots.length) return false;
    let p: string;
    try {
      p = fileURLToPath(rawUrl);
    } catch {
      return false;
    }
    const target = resolve(p).toLowerCase();
    return fileRoots.some((root) => {
      const r = resolve(root).toLowerCase();
      return target === r || target.startsWith(r + "\\") || target.startsWith(r + "/");
    });
  };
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
      async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
        const a = navigateSchema.parse(args);
        const sensitive = sensitiveNavigateTarget(a.url);
        if (sensitive?.kind === "file") {
          // Workspace fence (not just approval): even an approved
          // navigation must not let the model read arbitrary local
          // files (e.g. ~/.ssh) through the embedded browser.
          if (!fileUrlAllowed(a.url)) {
            return {
              content: `拒绝用浏览器打开工作区外的本地文件：${a.url}（只允许工作区/信任目录内的文件）`,
              isError: true,
            };
          }
          if (ctx?.permissionMode === "read-only") {
            return { content: "只读权限模式下禁止用浏览器打开本地文件", isError: true };
          }
          const refused = await gate(ctx, `用内置浏览器打开本地文件：${a.url}`, `navigate:file:${a.url}`);
          if (refused) return refused;
        } else if (sensitive?.kind === "private") {
          const refused = await gate(
            ctx,
            `用内置浏览器打开本机/内网地址：${a.url}`,
            `navigate:private:${sensitive.host || a.url}`,
          );
          if (refused) return refused;
        } else if (ctx?.permissionMode !== "danger-full-access") {
          // Public-looking hostname may still resolve into the
          // loopback/private range (DNS rebinding first resolution).
          const resolvedPrivate = await resolvesToPrivateHost(a.url);
          if (resolvedPrivate) {
            const refused = await gate(
              ctx,
              `用内置浏览器打开本机/内网地址：${a.url}`,
              `navigate:private:${resolvedPrivate}`,
            );
            if (refused) return refused;
          }
        }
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
      async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
        const a = evalSchema.parse(args);
        if (ctx?.permissionMode === "read-only") {
          return { content: "只读权限模式下禁止在页面中执行脚本", isError: true };
        }
        const refused = await gate(
          ctx,
          `在当前页面中执行脚本：${a.code.slice(0, 80)}${a.code.length > 80 ? "…" : ""}`,
          // Scope by script content, like run_script: remembering one
          // eval must not blanket-allow arbitrary scripts on any page.
          `eval:${createHash("sha256").update(a.code).digest("hex").slice(0, 12)}`,
        );
        if (refused) return refused;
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
