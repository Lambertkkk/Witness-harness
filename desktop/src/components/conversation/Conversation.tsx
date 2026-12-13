import { ArrowDown, ChevronRight, Lightbulb, LoaderCircle, ShieldCheck } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { formatElapsed } from "../../lib/format";
import { useAutoScroll } from "../../hooks/useAutoScroll";
import { SCROLL_TO_BOTTOM_EVENT, requestScrollToBottom } from "../../lib/scrollBridge";
import { useHarness } from "../../state/store";
import type { ConversationNode, FileAttachment } from "../../types/harness";
import { ConversationSkeleton } from "../ui/skeleton";
import { ApprovalCard } from "./ApprovalCard";
import { AssistantMessage } from "./AssistantMessage";
import { ErrorCard } from "./ErrorCard";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCallRow, iconFor, summarizeArgs } from "./ToolCallRow";
import { FilesCard, FilesCardList, isDeliverablePath } from "./FilesCard";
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
  // Switching to a session with persisted history: nodes are cleared
  // and the replay batch lands a beat later — show the skeleton, not
  // the Welcome page flashing in between. Explicit state (set only by
  // select/resume-failed, cleared by the first page) so NEW-session
  // creation never enters it; 8s safety timeout so a lost replay can
  // never pin the skeleton forever.
  const resumingRaw = state.resuming && nodes.length === 0;
  const [resumeTimedOut, setResumeTimedOut] = useState(false);
  useEffect(() => {
    if (!resumingRaw) {
      setResumeTimedOut(false);
      return;
    }
    const t = setTimeout(() => setResumeTimedOut(true), 8000);
    return () => clearTimeout(t);
  }, [resumingRaw, state.activeId]);
  const resuming = resumingRaw && !resumeTimedOut;
  const empty = !loading && !resuming && nodes.length === 0;

  // Stable identity so memoized row components actually bail out
  // during replay/streaming re-renders.
  const retryLast = useCallback(
    (node: ConversationNode) => {
      if (node.kind === "error") {
        adapter.sendPrompt("继续", []);
      } else if (node.kind === "assistant") {
        // Assistant "retry" re-sends the user prompt that produced
        // this reply (previously the handler early-returned on every
        // non-error node, making the button dead).
        const idx = nodes.indexOf(node);
        let userText = "";
        let userAttachments: FileAttachment[] = [];
        for (let i = idx - 1; i >= 0; i--) {
          const cand = nodes[i];
          if (cand.kind === "user") {
            userText = cand.text;
            userAttachments = cand.attachments ?? [];
            break;
          }
        }
        if (!userText) return;
        adapter.sendPrompt(userText, userAttachments);
      } else {
        return;
      }
      requestScrollToBottom();
    },
    [adapter, nodes],
  );

  const items = useMemo(
    () => renderItems(nodes, retryLast, reduce),
    [nodes, retryLast, reduce],
  );

  // Send = jump to the latest message and stay pinned while it runs,
  // even if the user had scrolled up into history.
  useEffect(() => {
    const onScrollRequest = () => {
      // Next frame: the optimistic bubble from this send has laid out.
      requestAnimationFrame(() => scrollToBottom());
    };
    window.addEventListener(SCROLL_TO_BOTTOM_EVENT, onScrollRequest);
    return () => window.removeEventListener(SCROLL_TO_BOTTOM_EVENT, onScrollRequest);
  }, [scrollToBottom]);

  // History paging: scrolling to the very top (or clicking the
  // sentinel row) loads the next older page; scroll position is
  // preserved across the prepend so the reading point doesn't jump.
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const restoreHeightRef = useRef<number | null>(null);
  const nodesLenRef = useRef(nodes.length);
  nodesLenRef.current = nodes.length;
  const loadOlder = useCallback(async () => {
    if (!state.historyHasMore || state.runStartedAt !== null) return;
    // Synchronous in-flight guard: the IntersectionObserver and the
    // sentinel button can both fire before React state updates, and
    // two concurrent page loads would prepend the same slice twice.
    if (loadingOlderRef.current) return;
    const el = ref.current;
    if (!el) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    restoreHeightRef.current = el.scrollHeight;
    const nodesBefore = nodesLenRef.current;
    try {
      await adapter.loadOlderHistory?.();
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
      // A failed/no-op load must not leave the compensation marker
      // armed: the next unrelated nodes change would then jump.
      if (nodesLenRef.current === nodesBefore) restoreHeightRef.current = null;
    }
  }, [adapter, ref, state.historyHasMore, state.runStartedAt]);

  useEffect(() => {
    const el = ref.current;
    const prev = restoreHeightRef.current;
    if (el && prev !== null) {
      el.scrollTop += el.scrollHeight - prev;
      restoreHeightRef.current = null;
    }
  }, [nodes, ref]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = ref.current;
    if (!sentinel || !root || !state.historyHasMore) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadOlder();
      },
      { root, threshold: 0 },
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [ref, loadOlder, state.historyHasMore]);

  return (
    <div className="canvas-dots relative min-h-0 flex-1 bg-[var(--color-canvas)]">
      <div
        ref={ref}
        onScroll={onScroll}
        className="h-full overflow-y-auto"
        // Screen readers announce streamed updates politely.
        aria-live="polite"
        aria-relevant="additions text"
      >
        {loading || resuming ? (
          <ConversationSkeleton />
        ) : empty ? (
          <Welcome />
        ) : (
          <div
            className="mx-auto flex w-full max-w-[var(--transcript-max)] flex-col px-6 py-4"
            style={{ gap: "var(--gap-block)" }}
          >
            {(state.historyHasMore || loadingOlder) && (
              <div ref={sentinelRef} className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void loadOlder()}
                  disabled={loadingOlder}
                  className="rounded-full border border-[var(--color-line)] px-3 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line-strong)] hover:text-[var(--color-secondary)] disabled:opacity-60"
                >
                  {loadingOlder
                    ? "加载中…"
                    : `上滑加载更早的消息（共 ${state.historyTotal} 条）`}
                </button>
              </div>
            )}
            {items}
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

type ActivityCat = { verb: string; noun: string; measure: string };

const TOOL_CATS: Record<string, ActivityCat> = {
  bash: { verb: "执行", noun: "命令", measure: "条" },
  read_file: { verb: "查看", noun: "文件", measure: "个" },
  write_file: { verb: "写入", noun: "文件", measure: "个" },
  edit_file: { verb: "编辑", noun: "文件", measure: "个" },
  list_dir: { verb: "查看", noun: "目录", measure: "个" },
  grep: { verb: "搜索", noun: "代码", measure: "次" },
  todo_write: { verb: "更新", noun: "任务", measure: "次" },
  browser_navigate: { verb: "打开", noun: "网页", measure: "次" },
  browser_snapshot: { verb: "抓取", noun: "网页", measure: "次" },
  browser_eval: { verb: "执行", noun: "脚本", measure: "次" },
  browser_screenshot: { verb: "截图", noun: "", measure: "次" },
  browser_history: { verb: "查阅", noun: "历史", measure: "次" },
  computer_screenshot: { verb: "截取", noun: "屏幕", measure: "次" },
  computer_click: { verb: "点击", noun: "屏幕", measure: "次" },
  computer_move: { verb: "移动", noun: "鼠标", measure: "次" },
  computer_type: { verb: "输入", noun: "文字", measure: "次" },
  computer_key: { verb: "按键", noun: "", measure: "次" },
  computer_hotkey: { verb: "快捷键", noun: "", measure: "次" },
  computer_scroll: { verb: "滚动", noun: "屏幕", measure: "次" },
  computer_wait: { verb: "等待", noun: "", measure: "次" },
};

function categoryOf(node: ConversationNode): ActivityCat {
  if (node.kind === "reasoning") return { verb: "思考", noun: "", measure: "次" };
  if (node.kind !== "tool") return { verb: "活动", noun: "", measure: "次" };
  if (node.name.includes("skill")) return { verb: "读取", noun: "技能", measure: "个" };
  return TOOL_CATS[node.name] ?? { verb: node.name, noun: "", measure: "次" };
}

/** "读取 1 个技能，思考 2 次，查看 1 个文件" — first-appearance order. */
function groupSummary(run: ConversationNode[]): string {
  const counts = new Map<string, number>();
  for (const node of run) {
    // Notices ride along inside the run (approval auto-allows) but
    // never count as activity steps themselves.
    if (node.kind !== "tool" && node.kind !== "reasoning") continue;
    const { verb, noun, measure } = categoryOf(node);
    const key = `${verb}|${noun}|${measure}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, n]) => {
      const [verb, noun, measure] = key.split("|");
      return `${verb}${noun} ${n} ${measure}`;
    })
    .join("，");
}

/**
 * Activity run in reference shape (prose-first): one quiet muted
 * summary line between prose paragraphs — icon of the first step,
 * category counts, failures flagged. Expanded it reveals the rows
 * (reasoning as one-line excerpts). Collapsed by default (including
 * while running) so the transcript height never jumps mid-turn; a
 * click toggles and sticks.
 */
function ActivityGroup({
  run,
  onRetry,
}: {
  run: ConversationNode[];
  onRetry: (node: ConversationNode) => void;
}) {
  const [override, setOverride] = useState<boolean | null>(null);
  const failed = run.filter((n) => n.kind === "tool" && n.status === "failed").length;
  const anyRunning = run.some(
    (n) =>
      (n.kind === "tool" && n.status === "running") ||
      (n.kind === "reasoning" && n.streaming),
  );
  // Default collapsed even while running: auto-expanding mid-turn and
  // auto-collapsing at settle made the transcript visibly jump twice
  // per turn. Progress still shows live via this summary line's counts
  // and the LiveActivity line; a click pins the group open.
  const open = override ?? false;
  const first = run[0];
  const FirstIcon =
    first?.kind === "tool" ? iconFor(first.name) : Lightbulb;

  return (
    // Negative margins tighten this row against the transcript's uniform
    // 12px gap: activity sits *inside* the turn's prose flow, so the
    // prose above and below it should stay close (user-turn boundaries
    // keep the full gap).
    <div className="-my-1.5">
      <button
        type="button"
        onClick={() => setOverride(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded-[var(--radius-chip)] px-1.5 py-1 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        {anyRunning ? (
          <LoaderCircle size={14} strokeWidth={1.5} className="shrink-0 animate-spin text-[var(--color-accent)]" aria-hidden />
        ) : (
          <FirstIcon size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-[var(--color-secondary)]">
          {groupSummary(run)}
          {failed > 0 && (
            <span className="text-[var(--color-del)]">，失败 {failed} 次</span>
          )}
        </span>
        <ChevronRight
          size={12}
          strokeWidth={1.5}
          className={cn(
            "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            open && "rotate-90",
          )}
        />
      </button>
      {open && (
        <div className="mb-0.5 ml-2 flex flex-col gap-1 border-l border-[var(--color-line)] pl-2">
          {run.map((node, i) => {
            const next = run[i + 1];
            const reasoningDurationMs =
              node.kind === "reasoning" && !node.streaming && next
                ? Math.max(0, next.at - node.at)
                : undefined;
            return (
              <NodeView
                key={node.key}
                node={node}
                onRetry={onRetry}
                inGroup
                reasoningDurationMs={reasoningDurationMs}
              />
            );
          })}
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
  // One-second tick so the elapsed counter visibly advances — the
  // spinner alone can't prove liveness if a tool call runs long.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const last = nodes.at(-1);
  if (last?.kind === "reasoning" && last.streaming) {
    // Suppress only when that reasoning is standalone (its own live
    // preview is on screen). Inside a collapsed activity group the
    // preview is hidden, so the live line must still show — that
    // combination previously left a blank gap above the composer
    // while the session was running.
    let activityCount = 0;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const nd = nodes[i];
      if (nd.kind === "tool" || nd.kind === "reasoning") {
        activityCount++;
        if (activityCount >= 2) break;
        continue;
      }
      if (nd.kind === "notice" && activityCount > 0) continue;
      break;
    }
    if (activityCount < 2) return null;
  }

  const turnStart = Math.max(
    0,
    nodes.map((n, i) => (n.kind === "user" ? i : -1)).reduce((a, b) => Math.max(a, b), -1) + 1,
  );
  const turnNodes = nodes.slice(turnStart);
  const turnTools = turnNodes.filter((n) => n.kind === "tool");
  const runningTool = [...turnTools]
    .reverse()
    .find((n) => n.kind === "tool" && n.status === "running");
  const turnStartAt = turnNodes[0]?.at;

  return (
    <div className="-my-0.5 flex items-center gap-1.5 px-1.5 py-1 text-[length:var(--font-size-body)]">
      {runningTool && runningTool.kind === "tool" ? (
        <>
          <LoaderCircle size={14} strokeWidth={1.5} className="shrink-0 animate-spin text-[var(--color-accent)]" aria-hidden />
          <span className="shrink-0 text-[var(--color-secondary)]">正在执行</span>
          <span className="min-w-0 truncate text-[var(--color-primary)]">
            {summarizeArgs(runningTool.name, runningTool.args)}
          </span>
          <span className="shrink-0 tabular-nums text-[var(--color-muted)]">
            已运行 {formatElapsed(runningTool.at, now)} | 已使用 {turnTools.length} 次工具
          </span>
        </>
      ) : (
        <>
          <LoaderCircle size={14} strokeWidth={1.5} className="shrink-0 animate-spin text-[var(--color-muted)]" aria-hidden />
          <span className="shrink-0 text-[var(--color-secondary)]">思考中…</span>
          {turnStartAt !== undefined && (
            <span className="tabular-nums text-[var(--color-muted)]">
              {formatElapsed(turnStartAt, now)}
            </span>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Nodes replayed from history (or a session switch) are already old:
 * animating 100+ fade-ins at once is pure startup/switch jank, so
 * only freshly streamed nodes get the enter animation.
 */
function isReplayOld(at: number): boolean {
  return Date.now() - at > 120_000;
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
      let activityCount = 0;
      while (i < nodes.length) {
        const nd = nodes[i];
        if (nd.kind === "tool" || nd.kind === "reasoning") {
          run.push(nd);
          activityCount++;
          i++;
          continue;
        }
        // Approval auto-allow notices sit between steps (approve →
        // run → approve → run…). Absorb mid-run notices into the
        // group instead of letting each one split the run into its
        // own one-step summary row.
        if (
          nd.kind === "notice" &&
          activityCount > 0 &&
          i + 1 < nodes.length &&
          (nodes[i + 1].kind === "tool" || nodes[i + 1].kind === "reasoning")
        ) {
          run.push(nd);
          i++;
          continue;
        }
        break;
      }
      if (activityCount >= 2) {
        items.push(<ActivityGroup key={run[0].key} run={run} onRetry={retryLast} />);
        continue;
      }
      for (const rn of run) {
        items.push(
          <motion.div
            key={rn.key}
            initial={reduce || isReplayOld(rn.at) ? false : { opacity: 0 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
            className="-my-1"
          >
            <NodeView node={rn} onRetry={retryLast} />
          </motion.div>,
        );
      }
      continue;
    }
    // Consecutive files nodes (history replay emits one per write_file
    // tool) merge into a single card stack so the deliverable fold in
    // FilesCardList applies across the whole burst, not per file.
    if (node.kind === "files") {
      const paths: string[] = [];
      const seen = new Set<string>();
      const firstKey = node.key;
      // Turn totals for the deliverable summary bar: walk back to the
      // last user node summing real line-diff stats from write/edit
      // tool nodes in this turn segment.
      let segAdded = 0;
      let segRemoved = 0;
      let hasStats = false;
      const segPaths = new Set<string>();
      for (let k = i - 1; k >= 0; k--) {
        const nd = nodes[k];
        if (nd.kind === "user") break;
        if (
          nd.kind === "tool" &&
          (nd.name === "write_file" || nd.name === "edit_file") &&
          nd.status === "ok"
        ) {
          // Summary-bar totals/count describe the final products only;
          // intermediate scripts have their own inline rows.
          const p = summarizeArgs(nd.name, nd.args);
          if (!isDeliverablePath(p)) continue;
          segPaths.add(p);
          if (typeof nd.linesAdded === "number") {
            hasStats = true;
            segAdded += nd.linesAdded;
          }
          if (typeof nd.linesRemoved === "number") {
            hasStats = true;
            segRemoved += nd.linesRemoved;
          }
        }
      }
      const stats = hasStats
        ? { added: segAdded, removed: segRemoved, count: segPaths.size }
        : undefined;
      while (i < nodes.length && nodes[i].kind === "files") {
        const fn = nodes[i];
        if (fn.kind === "files") {
          for (const p of fn.paths) {
            if (!seen.has(p)) {
              seen.add(p);
              paths.push(p);
            }
          }
        }
        i++;
      }
      items.push(
        <motion.div
          key={firstKey}
          initial={reduce || isReplayOld(node.at) ? false : { opacity: 0 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
          className="-my-1"
        >
          <FilesCardList paths={paths} stats={stats} />
        </motion.div>,
      );
      continue;
    }
    items.push(
      <motion.div
        key={node.key}
        initial={reduce || isReplayOld(node.at) ? false : { opacity: 0 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
        className={cn(
          node.kind === "user" && "flex justify-end",
          node.kind === "notice" && "-my-1",
        )}
      >
        <NodeView node={node} onRetry={retryLast} />
      </motion.div>,
    );
    i++;
  }
  return items;
}

function NodeView({
  node,
  onRetry,
  inGroup = false,
  reasoningDurationMs,
}: {
  node: ConversationNode;
  onRetry: (node: ConversationNode) => void;
  index?: number;
  inGroup?: boolean;
  reasoningDurationMs?: number;
}) {
  switch (node.kind) {
    case "user":
      return <UserMessage node={node} />;
    case "assistant":
      return <AssistantMessage node={node} onRetry={() => onRetry(node)} />;
    case "reasoning":
      return (
        <ReasoningBlock node={node} compact={inGroup} durationMs={reasoningDurationMs} />
      );
    case "tool":
      return <ToolCallRow node={node} />;
    case "approval":
      return <ApprovalCard node={node} />;
    case "files":
      return <FilesCard node={node} />;
    case "notice":
      // Left-aligned meta row with icon, aligned to the activity rows
      // above it (centered captions floated mid-column and read as
      // stray text between steps).
      return (
        <div
          className={cn(
            "flex items-center gap-1.5 px-1.5 text-[length:var(--font-size-body)]",
            node.level === "warn"
              ? "text-[var(--color-warning)]"
              : "text-[var(--color-muted)]",
          )}
        >
          <ShieldCheck size={14} strokeWidth={1.5} className="shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{node.message}</span>
        </div>
      );
    case "error":
      return <ErrorCard node={node} onRetry={() => onRetry(node)} />;
    default:
      return null;
  }
}



