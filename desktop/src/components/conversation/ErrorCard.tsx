import { RotateCcw } from "lucide-react";
import { memo, useState } from "react";
import type { ErrorNode } from "../../types/harness";
import { cn } from "../../lib/cn";

/**
 * A failed turn renders as one plain line inside the transcript — the
 * way DSH shows it: a red dot, the fixed label「本轮运行失败」in bold
 * danger type, and the provider message continuing on the same line.
 * No card, no border, no code face: a failure is part of the flow, not
 * a dialog interrupting it. Long messages collapse to two lines with
 * an explicit expand toggle; advice and retry stay as quiet text rows.
 */
export const ErrorCard = memo(
  function ErrorCard({
    node,
    onRetry,
  }: {
    node: ErrorNode;
    onRetry?: () => void;
  }) {
  const [expanded, setExpanded] = useState(false);
  const long = node.message.length > 140;

  return (
    <div className="w-full max-w-[var(--transcript-max)] py-1">
      <div className="flex gap-2">
        <span
          aria-hidden
          className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-danger)]"
        />
        <p className="m-0 min-w-0 flex-1 text-[length:var(--font-size-body)] leading-relaxed">
          <span className="font-semibold text-[var(--color-danger)]">本轮运行失败</span>{" "}
          <span
            className={cn(
              "whitespace-pre-wrap break-words text-[var(--color-secondary)]",
              long && !expanded && "line-clamp-2",
            )}
          >
            {node.message}
          </span>
        </p>
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="ml-3.5 mt-0.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
        >
          {expanded ? "收起全文" : "展开全文"}
        </button>
      )}
      {node.advice && (
        <p className="m-0 ml-3.5 mt-1 text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-muted)]">
          {node.advice}
        </p>
      )}
      {node.retryable && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="ml-3.5 mt-1.5 flex items-center gap-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:text-[var(--color-primary)]"
        >
          <RotateCcw size={12} strokeWidth={1.5} aria-hidden />
          重试本轮
        </button>
      )}
    </div>
  );
  },
  (a, b) => a.node === b.node,
);
