import { ArrowDown, ChevronRight, ListChecks, LoaderCircle, Terminal } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { useAutoScroll } from "../../hooks/useAutoScroll";
import { useHarness } from "../../state/store";
import type { ConversationNode } from "../../types/harness";
import { ConversationSkeleton } from "../ui/skeleton";
import { ApprovalCard } from "./ApprovalCard";
import { AssistantMessage } from "./AssistantMessage";
import { ErrorCard } from "./ErrorCard";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCallRow, summarizeArgs } from "./ToolCallRow";
import { FilesCard } from "./FilesCard";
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
            {renderItems(nodes, retryLast, reduce)}
            {state.runStartedAt !== null && <LiveActivity nodes={nodes} />}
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

type ActivityCategory = { label: string; unit: string };

const TOOL_CATEGORIES: Record<string, ActivityCategory> = {
  bash: { label: "执行命令", unit: "次" },
  read_file: { label: "查看文件", unit: "个" },
  write_file: { label: "写入文件", unit: "个" },
  edit_file: { label: "编辑文件", unit: "个" },
  grep: { label: "搜索", unit: "次" },
  list_dir: { label: "列出目录", unit: "个" },
};

function categoryOf(node: ConversationNode): ActivityCategory {
  if (node.kind === "reasoning") return { label: "思考", unit: "次" };
  if (node.kind !== "tool") return { label: "活动", unit: "次" };
  if (node.name.includes("skill")) return { label: "读取技能", unit: "个" };
  return TOOL_CATEGORIES[node.name] ?? { label: node.name, unit: "次" };
}

function groupSummary(run: ConversationNode[]): string {
  const counts = new Map<string, number>();
  for (const node of run) {
    const { label, unit } = categoryOf(node);
    const key = `${label}|${unit}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, n]) => {
      const [label, unit] = key.split("|");
      return `${label} ${n} ${unit}`;
    })
    .join("，");
}

/** Collapsed run of activity (tools + thinking) with a counting header. */
function ActivityGroup({
  run,
  onRetry,
}: {
  run: ConversationNode[];
  onRetry: (node: ConversationNode) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    // Negative margins tighten this row against the transcript's uniform
    // 12px gap: activity sits *inside* the turn's prose flow, so the
    // prose above and below it should stay close (user-turn boundaries
    // keep the full gap).
    <div className="-my-1.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded-[var(--radius-chip)] px-1.5 py-1 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        <ListChecks size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
          {groupSummary(run)}
        </span>
        <ChevronRight
          size={12}
          strokeWidth={1.5}
          className={cn(
            "shrink-0 rotate-90 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open && (
        <div className="mb-0.5 ml-2 flex flex-col gap-0.5 border-l border-[var(--color-line)] pl-2">
          {run.map((node) => (
            <NodeView key={node.key} node={node} onRetry={() => onRetry(node)} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Live line for the current turn: the running tool's human summary and the
 * tool count so far this turn, or a quiet 思考中… before any delta lands.
 * (A streaming reasoning block renders its own live preview instead.)
 */
function LiveActivity({ nodes }: { nodes: ConversationNode[] }) {
  const last = nodes.at(-1);
  if (last?.kind === "reasoning" && last.streaming) return null;

  const turnStart = Math.max(
    0,
    nodes.map((n, i) => (n.kind === "user" ? i : -1)).reduce((a, b) => Math.max(a, b), -1) + 1,
  );
  const turnTools = nodes.slice(turnStart).filter((n) => n.kind === "tool");
  const runningTool = [...turnTools]
    .reverse()
    .find((n) => n.kind === "tool" && n.status === "running");

  return (
    <div className="-my-1.5 flex items-center gap-1.5 px-1.5 py-1 text-[length:var(--font-size-meta)]">
      {runningTool && runningTool.kind === "tool" ? (
        <>
          <Terminal size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-accent)]" aria-hidden />
          <span className="shrink-0 text-[var(--color-secondary)]">正在执行</span>
          <span className="min-w-0 truncate text-[var(--color-primary)]">
            {summarizeArgs(runningTool.name, runningTool.args)}
          </span>
          <span className="shrink-0 text-[var(--color-muted)]">
            | 已使用 {turnTools.length} 次工具
          </span>
        </>
      ) : (
        <>
          <LoaderCircle size={14} strokeWidth={1.5} className="shrink-0 animate-spin text-[var(--color-muted)]" aria-hidden />
          <span className="text-[var(--color-secondary)]">思考中…</span>
        </>
      )}
    </div>
  );
}

/**
 * Render the timeline, collapsing long consecutive runs of tool/thinking
 * activity into one counting header row (click to expand the rows).
 */
function renderItems(
  nodes: ConversationNode[],
  retryLast: (node: ConversationNode) => void,
  reduce: boolean | null,
) {
  const items: ReactNode[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (node.kind === "tool" || node.kind === "reasoning") {
      const run: ConversationNode[] = [];
      while (i < nodes.length && (nodes[i].kind === "tool" || nodes[i].kind === "reasoning")) {
        run.push(nodes[i]);
        i++;
      }
      if (run.length >= 3) {
        items.push(<ActivityGroup key={run[0].key} run={run} onRetry={retryLast} />);
        continue;
      }
      for (const rn of run) {
        items.push(
          <motion.div
            key={rn.key}
            initial={reduce ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
          >
            <NodeView node={rn} onRetry={() => retryLast(rn)} />
          </motion.div>,
        );
      }
      continue;
    }
    items.push(
      <motion.div
        key={node.key}
        initial={reduce ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
        className={cn(node.kind === "user" && "flex justify-end")}
      >
        <NodeView node={node} onRetry={() => retryLast(node)} />
      </motion.div>,
    );
    i++;
  }
  return items;
}

function NodeView({
  node,
  onRetry,
}: {
  node: ConversationNode;
  onRetry: () => void;
  index?: number;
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
    case "files":
      return <FilesCard node={node} />;
    case "notice":
      return (
        <p
          className={cn(
            "m-0 text-center text-[length:var(--font-size-meta)]",
            node.level === "warn"
              ? "text-[var(--color-warning)]"
              : "text-[var(--color-muted)]",
          )}
        >
          {node.message}
        </p>
      );
    case "error":
      return <ErrorCard node={node} onRetry={onRetry} />;
    default:
      return null;
  }
}



