import { Brain, ChevronRight } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/cn";
import type { ReasoningNode } from "../../types/harness";

/**
 * Thinking, in the reference client's shape: a single quiet header row
 * (brain icon + 思考过程). While streaming, the latest lines preview under
 * the header; when done it collapses to the header alone until expanded.
 */
export function ReasoningBlock({ node }: { node: ReasoningNode }) {
  const [open, setOpen] = useState(false);
  const showBody = open || node.streaming;

  const preview = node.streaming
    ? node.text
        .split("\n")
        .filter((l) => l.trim() !== "")
        .slice(-3)
        .join("\n")
    : node.text;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded-[var(--radius-chip)] px-1.5 py-1 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        <Brain
          size={14}
          strokeWidth={1.5}
          className="shrink-0 text-[var(--color-muted)]"
          aria-hidden
        />
        <span className="shrink-0 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
          思考过程
        </span>
        <ChevronRight
          size={11}
          strokeWidth={1.5}
          className={cn(
            "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            open && "rotate-90",
          )}
        />
        {node.streaming && (
          <span className="ml-auto h-1 w-1 shrink-0 animate-pulse rounded-full bg-[var(--color-accent)]" />
        )}
      </button>

      {showBody && (
        <div className="mb-1 ml-2 mt-0.5 border-l border-[var(--color-line)] pl-3 text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-secondary)]">
          <p className="m-0 whitespace-pre-wrap break-words">{preview}</p>
        </div>
      )}
    </div>
  );
}
