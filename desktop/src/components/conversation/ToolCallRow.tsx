import { Check, ChevronRight, FileText, Globe, LoaderCircle, MousePointerClick, Search, Terminal, Wrench, X, type LucideIcon } from "lucide-react";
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

/**
 * A tool call as one quiet summary line (chevron · status dot · icon · verb ·
 * human summary · status), in the UI face throughout — raw args/output only
 * appear in the expanded detail block, in code type.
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
        <span className="shrink-0 text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
          {verb}
        </span>
        {summary && (
          <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
            {summary}
          </span>
        )}
        <span className={cn("ml-auto shrink-0 text-[length:var(--font-size-caption)] tabular-nums", statusTone)}>
          {statusText}
        </span>
      </button>

      {open && (
        <div className="mb-1 ml-2 mt-1 border-l border-[var(--color-line)] pl-3">
          <div className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
            参数
          </div>
          <pre className="m-0 mt-0.5 whitespace-pre-wrap break-words font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-secondary)]">
            {node.args || "—"}
          </pre>
          <div className="mt-2 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
            输出
          </div>
          <pre className="m-0 mt-0.5 max-h-64 overflow-auto whitespace-pre-wrap break-words font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-secondary)]">
            {node.output || node.summary || "（无输出）"}
          </pre>
        </div>
      )}
    </div>
  );
}
