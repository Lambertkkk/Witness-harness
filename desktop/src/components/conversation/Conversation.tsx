import { ArrowDown } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "../../lib/cn";
import { useAutoScroll } from "../../hooks/useAutoScroll";
import { useHarness } from "../../state/store";
import type { ConversationNode } from "../../types/harness";
import { ConversationSkeleton } from "../ui/skeleton";
import { ApprovalCard } from "./ApprovalCard";
import { AssistantMessage } from "./AssistantMessage";
import { ErrorCard } from "./ErrorCard";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCallRow } from "./ToolCallRow";
import { UserMessage } from "./UserMessage";
import { Welcome } from "../Welcome";

export function Conversation() {
  const { state, adapter } = useHarness();
  const nodes = state.nodes;
  const { ref, atBottom, onScroll, scrollToBottom } = useAutoScroll<HTMLDivElement>([
    nodes,
  ]);
  const reduce = useReducedMotion();

  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const loading = state.connection === "connecting" && nodes.length === 0;
  const empty = !loading && nodes.length === 0;

  const retryLast = (node: ConversationNode) => {
    if (node.kind !== "error") return;
    adapter.sendPrompt("继续", []);
  };

  return (
    <div className="relative min-h-0 flex-1 bg-[var(--color-canvas)]">
      <div
        ref={ref}
        onScroll={onScroll}
        className="h-full overflow-y-auto scroll-smooth"
        // Screen readers announce streamed updates politely.
        aria-live="polite"
        aria-relevant="additions text"
      >
        {loading ? (
          <ConversationSkeleton />
        ) : empty ? (
          <Welcome />
        ) : (
          <div
            className="mx-auto flex w-full max-w-[var(--transcript-max)] flex-col px-6 py-4"
            style={{ gap: "var(--gap-block)" }}
          >
            {nodes.map((node, i) => (
              <motion.div
                key={node.key}
                initial={reduce ? false : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                className={cn(node.kind === "user" && "flex justify-end")}
              >
                <NodeView node={node} onRetry={() => retryLast(node)} index={i} />
              </motion.div>
            ))}
            <div className="h-2" />
          </div>
        )}
      </div>

      {!atBottom && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="回到底部"
          title="回到底部"
          className="absolute bottom-[var(--spacing-3)] left-1/2 grid h-9 w-9 -translate-x-1/2 place-items-center rounded-full border border-[var(--color-line-strong)] bg-[var(--color-elevated)] text-[var(--color-secondary)] shadow-[var(--shadow-tooltip)] transition-colors hover:text-[var(--color-primary)]"
        >
          <ArrowDown size={16} strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}

function NodeView({
  node,
  onRetry,
}: {
  node: ConversationNode;
  onRetry: () => void;
  index: number;
}) {
  switch (node.kind) {
    case "user":
      return <UserMessage node={node} />;
    case "assistant":
      return <AssistantMessage node={node} onRetry={onRetry} />;
    case "reasoning":
      return <ReasoningBlock node={node} />;
    case "tool":
      return <ToolCallRow node={node} />;
    case "approval":
      return <ApprovalCard node={node} />;
    case "error":
      return <ErrorCard node={node} onRetry={onRetry} />;
    default:
      return null;
  }
}



