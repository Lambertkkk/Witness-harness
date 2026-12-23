import { memo } from "react";
import type { AssistantNode } from "../../types/harness";
import { MarkdownView } from "./MarkdownView";
import { MessageActions } from "./MessageActions";

/**
 * Memoized by node identity: during history replay / streaming every
 * dispatch re-renders the transcript root, but settled messages keep
 * their node object, so their markdown is not re-parsed each time.
 */
export const AssistantMessage = memo(
  function AssistantMessage({
    node,
    onRetry,
    onBranch,
  }: {
    node: AssistantNode;
    onRetry?: () => void;
    onBranch?: () => void;
  }) {
    return (
      <div className="group/msg flex w-full max-w-3xl flex-col gap-1.5">
        {/* Assistant prose is bare text on the canvas — no card, no border.
            User messages keep the block skin; that asymmetry is the hierarchy. */}
        <div className="text-[length:var(--font-size-prose)] leading-[var(--line-height-prose)] text-[var(--color-secondary)]">
          <MarkdownView text={node.text} />
          {node.streaming && (
            <span
              className="ml-0.5 inline-block w-[var(--indicator)] animate-pulse bg-[var(--color-accent)] align-baseline"
              style={{ height: "1em", transform: "translateY(0.15em)" }}
              aria-hidden
            />
          )}
        </div>
        <MessageActions
          text={node.text}
          onRetry={onRetry}
          onBranch={onBranch}
          at={node.at}
          streaming={node.streaming}
        />
      </div>
    );
  },
  (a, b) => a.node === b.node,
);
