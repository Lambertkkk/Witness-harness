import { Check, CheckCircle2, ChevronRight, Circle, FileText, Globe, LoaderCircle, MousePointerClick, Search, Terminal, Wrench, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "../../lib/cn";
import { formatDuration } from "../../lib/format";
import type { ToolNode } from "../../types/harness";
import { Icon } from "../../ui/primitives/Icon";
import { ToolDot } from "../StatusDot";

const ICONS: Record<string, LucideIcon> = {
  bash: Terminal,
  read_file: FileText,
  write_file: FileText,
  edit_file: FileText,
  list_dir: Search,
  grep: Search,
};

const VERBS: Record<string, string> = {
  bash: "执行命令",
  read_file: "读取文件",
  write_file: "写入文件",
  edit_file: "编辑文件",
  list_dir: "列出目录",
  grep: "搜索代码",
  browser_navigate: "打开网页",
  browser_snapshot: "页面快照",
  browser_eval: "执行页面脚本",
  browser_screenshot: "页面截图",
  browser_history: "浏览器历史",
  computer_screenshot: "屏幕截图",
  computer_click: "点击屏幕",
  computer_move: "移动鼠标",
  computer_type: "输入文字",
  computer_key: "按键",
  computer_hotkey: "快捷键",
  computer_scroll: "滚动屏幕",
  computer_wait: "等待",
};

export function iconFor(name: string): LucideIcon {
  const exact = ICONS[name];
  if (exact) return exact;
  if (name.startsWith("browser_")) return Globe;
  if (name.startsWith("computer_")) return MousePointerClick;
  return Wrench;
}

function verbFor(name: string): string {
  return VERBS[name] ?? name;
}

function truncate(text: string, max = 56): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

/** Human one-line summary of a tool call (never raw JSON). */
export function summarizeArgs(name: string, args: string): string {
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = JSON.parse(args) as Record<string, unknown>;
  } catch {
    return truncate(args);
  }
  if (!parsed) return "";
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
  switch (name) {
    case "bash":
      return truncate(str(parsed["command"]).split(/\r?\n/)[0] ?? "");
    case "read_file":
    case "write_file":
    case "edit_file":
      return truncate(base(str(parsed["path"])));
    case "grep":
      return truncate([str(parsed["pattern"]), base(str(parsed["path"]))].filter(Boolean).join(" "));
    case "list_dir":
      return truncate(base(str(parsed["path"])));
    default: {
      const first = Object.values(parsed).find((v) => typeof v === "string") ?? "";
      return truncate(typeof first === "string" ? first : "");
    }
  }
}

function parseArgs(args: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(args) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Short language badge for a file row (JS/PY/TS/…), reference-style. */
function extBadgeLabel(path: string): string {
  const base = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "FILE";
  const ext = base.slice(dot + 1).toLowerCase();
  const map: Record<string, string> = {
    js: "JS", mjs: "JS", cjs: "JS", ts: "TS", tsx: "TS", jsx: "JS",
    py: "PY", json: "{}" , md: "MD", html: "HTM", htm: "HTM",
    css: "CSS", pptx: "PPT", ppt: "PPT", docx: "DOC", doc: "DOC",
    pdf: "PDF", xlsx: "XLS", xls: "XLS", zip: "ZIP", png: "IMG",
    jpg: "IMG", jpeg: "IMG", gif: "IMG", webp: "IMG", svg: "SVG",
    sh: "SH", ps1: "PS", sql: "SQL", yaml: "YML", yml: "YML",
    txt: "TXT", csv: "CSV",
  };
  return map[ext] ?? ext.slice(0, 4).toUpperCase();
}

/** Client-side fallback diff stats for edit_file (segment-level). */
function clientEditStats(node: ToolNode): { added: number; removed: number } | undefined {
  if (typeof node.linesAdded === "number" && typeof node.linesRemoved === "number") {
    return { added: node.linesAdded, removed: node.linesRemoved };
  }
  if (node.name !== "edit_file" || node.status !== "ok") return undefined;
  const a = parseArgs(node.args);
  const oldStr = typeof a?.["old_string"] === "string" ? (a["old_string"] as string) : "";
  const newStr = typeof a?.["new_string"] === "string" ? (a["new_string"] as string) : "";
  if (!oldStr && !newStr) return undefined;
  const split = (t: string) => (t.length === 0 ? [] : t.split(/\r?\n/));
  const oldLines = split(oldStr);
  const newLines = split(newStr);
  const counts = new Map<string, number>();
  for (const l of oldLines) counts.set(l, (counts.get(l) ?? 0) + 1);
  let common = 0;
  for (const l of newLines) {
    const c = counts.get(l) ?? 0;
    if (c > 0) {
      common++;
      counts.set(l, c - 1);
    }
  }
  return { added: newLines.length - common, removed: oldLines.length - common };
}

/** todo_write results arrive as a marked-up numbered list; render it
 *  as an actual checklist instead of a code-font text dump. */
function TodoChecklist({ output }: { output: string }) {
  const lines = output.split(/\r?\n/);
  const items = lines
    .map((l) => /^(\d+)\.\s*\[(x|~| )?\]\s*(.*)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m);
  if (items.length === 0) return null;
  const header = lines[0]?.trim();
  return (
    <div>
      {header && !/^\d+\./.test(header) && (
        <p className="m-0 mb-1.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          {header}
        </p>
      )}
      <div className="flex flex-col gap-1">
        {items.map((m, i) => {
          const mark = m[2] ?? " ";
          const text = m[3] ?? "";
          return (
            <div key={i} className="flex items-start gap-2 text-[length:var(--font-size-body)]">
              {mark === "x" ? (
                <CheckCircle2
                  size={14}
                  strokeWidth={1.5}
                  aria-hidden
                  className="mt-0.5 shrink-0 text-[var(--dot-running)]"
                />
              ) : mark === "~" ? (
                <LoaderCircle
                  size={14}
                  strokeWidth={1.5}
                  aria-hidden
                  className="mt-0.5 shrink-0 animate-spin text-[var(--color-accent)]"
                />
              ) : (
                <Circle
                  size={14}
                  strokeWidth={1.5}
                  aria-hidden
                  className="mt-0.5 shrink-0 text-[var(--color-muted)]"
                />
              )}
              <span
                className={cn(
                  "min-w-0",
                  mark === "x"
                    ? "text-[var(--color-muted)]"
                    : mark === "~"
                      ? "text-[var(--color-primary)]"
                      : "text-[var(--color-secondary)]",
                )}
              >
                {text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Expanded tool detail, reference-style: no raw JSON parameter dump.
 * The row line already carries the human summary; the detail is the
 * output, in code type for machine output (bash/read/search) and the
 * UI face for prose results (todo lists). Bash also repeats its full
 * command, since the row only shows the first line.
 */
function ToolDetail({ node }: { node: ToolNode }) {
  const output = node.output || node.summary || "";
  const parsed = parseArgs(node.args);
  const command =
    node.name === "bash" && typeof parsed?.["command"] === "string"
      ? (parsed["command"] as string)
      : "";
  const proseTools = new Set(["todo_write"]);
  return (
    <div className="flex flex-col gap-2.5">
      {command && (
        <div>
          <div className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
            命令
          </div>
          <pre className="m-0 mt-0.5 whitespace-pre-wrap break-words font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-secondary)]">
            {command}
          </pre>
        </div>
      )}
      {node.name === "todo_write" && output ? (
        <TodoChecklist output={output} />
      ) : (
        <div>
          <div className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
            输出
          </div>
          {proseTools.has(node.name) ? (
            <p className="m-0 mt-0.5 whitespace-pre-wrap break-words text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-secondary)]">
              {output || "（无输出）"}
            </p>
          ) : (
            <pre className="m-0 mt-0.5 max-h-64 overflow-auto whitespace-pre-wrap break-words font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-secondary)]">
              {output || "（无输出）"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A tool call as one quiet summary line (chevron · status dot · icon · verb ·
 * human summary · status), in the UI face throughout — raw args/output only
 * appear in the expanded detail block, in code type.
 *
 * write_file/edit_file render as a bordered file row instead (language
 * badge · filename · +N −M · chevron): mid-run scratch files stay
 * visible in the flow as compact bars rather than text lines.
 */
export function ToolCallRow({ node }: { node: ToolNode }) {
  const [open, setOpen] = useState(false);
  const IconComponent = iconFor(node.name);
  const verb = verbFor(node.name);
  const summary = summarizeArgs(node.name, node.args);

  // Live elapsed clock while running, so a long tool call visibly
  // progresses instead of looking frozen.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (node.status !== "running") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [node.status]);

  // Version A status treatment: icon carries the state (✓ / ✕ /
  // spinner), the word only appears where it adds information
  // (running elapsed, failure, interruption) — completed rows just
  // show their duration.
  const statusText =
    node.status === "running"
      ? `运行中 ${formatDuration(Math.max(0, now - node.at))}`
      : node.status === "failed"
        ? "失败"
        : node.status === "aborted"
          ? "已中断"
          : node.durationMs
            ? formatDuration(node.durationMs)
            : "";

  const statusTone =
    node.status === "running"
      ? "text-[var(--color-accent)]"
      : node.status === "failed"
        ? "text-[var(--color-del)]"
        : "text-[var(--color-muted)]";

  // Completed rows read in the past tense, like the reference client
  // ("已读取文件 SKILL.md", "已执行 …").
  const displayVerb = node.status === "ok" ? `已${verb}` : verb;

  if (node.name === "write_file" || node.name === "edit_file") {
    const stats = clientEditStats(node);
    const badge = extBadgeLabel(summary);
    return (
      <div className="rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)]">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
        >
          <span
            aria-hidden
            className="inline-flex h-5 min-w-6 shrink-0 items-center justify-center rounded-[var(--radius-chip)] bg-[var(--color-hover)] px-1 font-code text-[length:var(--font-size-caption)] font-semibold tracking-wide text-[var(--color-primary)]"
          >
            {badge}
          </span>
          <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-[var(--color-primary)]">
            {summary}
          </span>
          {node.status === "running" ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-accent)]">
              <LoaderCircle size={12} strokeWidth={1.5} aria-hidden className="animate-spin" />
              {formatDuration(Math.max(0, now - node.at))}
            </span>
          ) : node.status === "failed" || node.status === "aborted" ? (
            <span className="flex shrink-0 items-center gap-1 text-[length:var(--font-size-caption)] text-[var(--color-del)]">
              <X size={12} strokeWidth={1.5} aria-hidden />
              {node.status === "failed" ? "失败" : "已中断"}
            </span>
          ) : stats ? (
            <span className="flex shrink-0 items-center gap-1.5 font-code text-[length:var(--font-size-caption)] tabular-nums">
              <span className="text-[var(--dot-running)]">+{stats.added}</span>
              <span className="text-[var(--color-del)]">−{stats.removed}</span>
            </span>
          ) : null}
          <ChevronRight
            aria-hidden
            strokeWidth={1.5}
            className={cn(
              "size-3.5 shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
              open && "rotate-90",
            )}
          />
        </button>
        {open && (
          <div className="border-t border-[var(--color-line)] px-2.5 py-2">
            <ToolDetail node={node} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded-[var(--radius-chip)] px-1.5 py-1 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        <ChevronRight
          aria-hidden
          strokeWidth={1.5}
          className={cn(
            "size-3.5 shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            open && "rotate-90",
          )}
        />
        {node.status === "running" ? (
          <LoaderCircle
            size={13}
            strokeWidth={1.5}
            aria-hidden
            className="shrink-0 animate-spin text-[var(--color-accent)]"
          />
        ) : node.status === "ok" ? (
          <Check
            size={13}
            strokeWidth={1.5}
            aria-hidden
            className="shrink-0 text-[var(--color-muted)]"
          />
        ) : node.status === "failed" ? (
          <X size={13} strokeWidth={1.5} aria-hidden className="shrink-0 text-[var(--color-del)]" />
        ) : (
          <ToolDot status={node.status} />
        )}
        <Icon icon={IconComponent} size="sm" className="shrink-0 text-[var(--color-muted)]" />
        <span className="shrink-0 text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
          {displayVerb}
        </span>
        {summary && (
          <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-[var(--color-secondary)]">
            {summary}
          </span>
        )}
        <span className={cn("ml-auto shrink-0 text-[length:var(--font-size-caption)] tabular-nums", statusTone)}>
          {statusText}
        </span>
      </button>

      {open && (
        <div className="mb-1 ml-2 mt-1 border-l border-[var(--color-line)] pl-3">
          <ToolDetail node={node} />
        </div>
      )}
    </div>
  );
}
