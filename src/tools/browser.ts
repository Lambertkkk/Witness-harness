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
  // Audit M2: full IANA special-purpose ranges, not just 10/8 + 192.168/16.
  const a = (addr >>> 24) & 0xff;
  const b = (addr >>> 16) & 0xff;
  const c = (addr >>> 8) & 0xff;
  return (
    a === 0 || // 0.0.0.0/8 "this network"
    a === 10 || // 10.0.0.0/8
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 carrier-grade NAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0.0/24 IETF + 192.0.2.0/24 doc
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 documentation
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 documentation
    a >= 240 // 240.0.0.0/4 reserved + 255.255.255.255 broadcast
  );
}

/** Expand an IPv6 literal into 8 16-bit groups; null when unparseable. */
function parseIpv6Groups(raw: string): number[] | null {
  let s = raw.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!s.includes(":")) return null;
  // Embedded IPv4 tail (`::ffff:127.0.0.1`) → two hex groups.
  const v4 = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const ip = parseIpv4Strict(v4[2]!);
    if (ip === null) return null;
    s = `${v4[1]}${((ip >>> 16) & 0xffff).toString(16)}:${(ip & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parseGroups(halves[0] ?? "");
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parseGroups(halves[1] ?? "");
  if (!tail) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function parseIpv4Strict(host: string): number | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  let addr = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    addr = ((addr << 8) | n) >>> 0;
  }
  return addr;
}

/** Is an IPv6 literal loopback/private/link-local/special (audit M2)? */
function isPrivateIpv6(groups: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const embeddedV4 = ((g6 << 16) | g7) >>> 0;
  const allZeroPrefix = (n: number): boolean => {
    for (let i = 0; i < n; i++) if (groups[i] !== 0) return false;
    return true;
  };
  if (groups.every((g) => g === 0)) return true; // ::/128 unspecified
  if (allZeroPrefix(7) && g7 === 1) return true; // ::1 loopback
  // ::ffff:0:0/96 IPv4-mapped and ::/96 IPv4-compatible.
  if (allZeroPrefix(5) && (g5 === 0xffff || g5 === 0)) {
    return isPrivateIpv4(embeddedV4);
  }
  // 64:ff9b::/96 NAT64 well-known prefix.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateIpv4(embeddedV4);
  }
  // 2002::/16 6to4 tunnels to an arbitrary IPv4 destination.
  if (g0 === 0x2002) return true;
  if (g0 === 0x2001 && g1 === 0x0000) return true; // 2001::/32 Teredo
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64 discard
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

function normalizeNavUrl(rawUrl: string): string {
  const t = rawUrl.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
  try {
    return new URL(withScheme).href;
  } catch {
    return t;
  }
}

/**
 * file:/private:sensitive targets and non-web schemes need approval
 * (audit M2). Returns:
 *  - file:   local file URL (workspace fence still applies)
 *  - private: loopback/private/link-local literal or unparseable URL (fail closed)
 *  - scheme: data:/blob:/javascript:/about:/... — refused outright
 */
function sensitiveNavigateTarget(
  rawUrl: string,
): { kind: "file" | "private" | "scheme"; host: string; canonical: string } | null {
  const t = rawUrl.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    // Unparseable: err on the approval side (fail closed).
    return { kind: "private", host: "", canonical: t };
  }
  const canonical = u.href;
  if (u.protocol === "file:") return { kind: "file", host: "", canonical };
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { kind: "scheme", host: u.protocol.replace(/:$/, ""), canonical };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  // No hostname (e.g. `http:///x`) → treat as private/fail closed.
  if (!host) return { kind: "private", host: "", canonical };
  const ip = parseLooseIpv4(host);
  if (ip !== null) {
    return isPrivateIpv4(ip) ? { kind: "private", host, canonical } : null;
  }
  if (host.includes(":")) {
    const groups = parseIpv6Groups(host);
    // Unparseable IPv6-looking host: fail closed.
    if (!groups) return { kind: "private", host, canonical };
    return isPrivateIpv6(groups) ? { kind: "private", host, canonical } : null;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return { kind: "private", host, canonical };
  }
  return null;
}

function isPrivateIp(addr: string): boolean {
  const v4 = parseLooseIpv4(addr);
  if (v4 !== null) return isPrivateIpv4(v4);
  const groups = parseIpv6Groups(addr);
  return groups !== null && isPrivateIpv6(groups);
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rows = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_res, rej) => {
        timer = setTimeout(() => rej(new Error("dns timeout")), 1500);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    for (const r of rows) {
      if (isPrivateIp(r.address)) return host;
    }
    return null;
  } catch {
    // Audit M2: fail closed — an unresolvable/timed-out hostname cannot be
    // proven public (DNS rebinding / internal-only names), so it goes through
    // the same approval gate as a literal private address.
    return host;
  }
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
        // Audit M2: scope remembered approvals by a digest of the full target
        // URL, so approving one private/file page never widens into any other
        // host, port or path.
        const digest = (s: string): string =>
          createHash("sha256").update(s).digest("hex").slice(0, 16);
        // Only true when THIS navigation was explicitly approved (or the user
        // opted out of all prompts via danger-full-access). The main process
        // uses it as a one-shot allowance for private-network requests.
        let allowPrivate = false;
        if (sensitive?.kind === "scheme") {
          return {
            content: `拒绝用浏览器打开非 http/https 链接（${sensitive.host || "未知协议"}）：${a.url}`,
            isError: true,
          };
        }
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
          const refused = await gate(
            ctx,
            `用内置浏览器打开本地文件：${a.url}`,
            `navigate:file:${digest(sensitive.canonical)}`,
          );
          if (refused) return refused;
        } else if (sensitive?.kind === "private") {
          const refused = await gate(
            ctx,
            `用内置浏览器打开本机/内网地址：${a.url}`,
            `navigate:private:${digest(sensitive.canonical)}`,
          );
          if (refused) return refused;
          allowPrivate = true;
        } else if (ctx?.permissionMode === "danger-full-access") {
          // Full Access opted out of gates; the main-process guard still needs
          // an explicit per-navigation flag so redirects into private ranges
          // from *public* pages stay blocked.
          allowPrivate = true;
        } else if (ctx && typeof ctx.askApproval === "function") {
          // Public-looking hostname may still resolve into the
          // loopback/private range (DNS rebinding first resolution). Failures
          // and timeouts fail closed to the gate.
          const resolvedPrivate = await resolvesToPrivateHost(a.url);
          if (resolvedPrivate) {
            const refused = await gate(
              ctx,
              `用内置浏览器打开本机/内网地址：${a.url}`,
              `navigate:private:${digest(normalizeNavUrl(a.url))}`,
            );
            if (refused) return refused;
            allowPrivate = true;
          }
        }
        try {
          const result = await control("navigate", { url: a.url, allowPrivate });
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
        let pageUrl = "";
        try {
          const page = asRecord(await control("state"));
          if (page && typeof page["url"] === "string") pageUrl = page["url"];
        } catch {
          /* no browser target yet → empty origin, still requires exact code */
        }
        const codeDigest = createHash("sha256").update(a.code).digest("hex").slice(0, 16);
        const originDigest = createHash("sha256").update(pageUrl).digest("hex").slice(0, 16);
        const refused = await gate(
          ctx,
          `在当前页面（${pageUrl || "未打开页面"}）中执行脚本：\n${a.code}`,
          // Bind remembered eval approval to BOTH the exact page URL and the
          // full script digest. Showing the full code avoids hiding payload in
          // the 81st character. Audit M3.
          `eval:${originDigest}:${codeDigest}`,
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
