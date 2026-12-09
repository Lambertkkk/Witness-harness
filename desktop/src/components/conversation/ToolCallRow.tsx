import { ChevronRight, FileText, Search, Terminal, Wrench, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import { formatDuration } from "../../lib/format";
import type { ToolNode } from "../../types/harness";
import { Icon } from "../../ui/primitives/Icon";
import { Text } from "../../ui/primitives/Text";
import { ToolDot } from "../StatusDot";

const ICONS: Record<string, LucideIcon> = {
  bash: Terminal,
  read_file: FileText,
  write_file: FileText,
  edit_file: FileText,
  list_dir: Search,
  grep: Search,
};

function prettifyArgs(args: string): string {
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>;
    const first = Object.entries(parsed)[0];
    if (!first) return "";
    const [, v] = first;
    const text = typeof v === "string" ? v : JSON.stringify(v);
    return text.length > 72 ? text.slice(0, 72) + "…" : text;
  } catch {
    return args.length > 72 ? args.slice(0, 72) + "…" : args;
  }
}

/**
 * A tool call as one quiet summary line (icon · name · arg preview · status),
 * like a step trace rather than a card. Expanding reveals the parameters and
 * output in a left-ruled detail block, the same language as an expanded
 * reasoning block.
 */
export function ToolCallRow({ node }: { node: ToolNode }) {
  const [open, setOpen] = useState(false);
  const IconComponent = ICONS[node.name] ?? Wrench;
  const preview = prettifyArgs(node.args);

  const statusText =
    node.status === "running"
      ? "运行中"
      : node.status === "failed"
        ? "失败"
        : node.status === "aborted"
          ? "已中断"
          : node.durationMs
            ? formatDuration(node.durationMs)
            : "已完成";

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
        <ToolDot status={node.status} />
        <Icon icon={IconComponent} size="sm" className="shrink-0 text-[var(--color-muted)]" />
        <span className="shrink-0 font-code text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
          {node.name}
        </span>
        {preview && (
          <span className="min-w-0 flex-1 truncate font-code text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            {preview}
          </span>
        )}
        <Text
          as="span"
          size="caption"
          numeric
          className={cn("ml-auto shrink-0 font-code", statusTone)}
        >
          {statusText}
        </Text>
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
