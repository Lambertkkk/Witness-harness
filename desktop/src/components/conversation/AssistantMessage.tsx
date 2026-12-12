import type { AssistantNode } from "../../types/harness";
import { MarkdownView } from "./MarkdownView";
import { MessageActions } from "./MessageActions";

export function AssistantMessage({
  node,
  onRetry,
  onBranch,
}: {
  node: AssistantNode;
  onRetry?: () => void;
  onBranch?: () => void;
}) {
  return (
    <div className="group/msg flex w-full max-w-3xl flex-col gap-0.5">
      {/* Assistant prose is bare text on the canvas — no card, no border.
          User messages keep the block skin; that asymmetry is the hierarchy. */}
      <div className="text-[length:var(--font-size-prose)] leading-[var(--line-height-prose)] text-[var(--color-primary)]">
        <MarkdownView text={node.text} />
        {node.streaming && (
          <span
            className="ml-0.5 inline-block h-[1em] w-[var(--indicator)] translate-y-[0.15em] animate-pulse bg-[var(--color-accent)] align-baseline"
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
}
