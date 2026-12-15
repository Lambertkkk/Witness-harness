import { ArrowDown, ChevronRight, Lightbulb, LoaderCircle, ShieldCheck } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { formatElapsed } from "../../lib/format";
import {
  TRANSCRIPT_WINDOW,
  expandedAnchorKey,
  isBatchArrival,
  windowStartIndex,
} from "../../lib/transcriptWindow";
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
  const activeId = state.activeId;

  // Bounded render window (see lib/transcriptWindow): switching to a
  // session with a long history used to mount EVERY replayed node in
  // one commit — markdown parsing, code highlighting, image decode
  // and layout for hundreds of nodes froze the window. Only the
  // tail window mounts; older nodes expand upward in chunks.
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const anchorKeyRef = useRef<string | null>(null);
  anchorKeyRef.current = anchorKey;
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const winStart = windowStartIndex(nodes, anchorKey, TRANSCRIPT_WINDOW);
  const visibleNodes = useMemo(() => nodes.slice(winStart), [nodes, winStart]);
  const visibleNodesRef = useRef(visibleNodes);
  visibleNodesRef.current = visibleNodes;
  const hasHiddenOlder = winStart > 0;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const { ref, atBottom, onScroll, scrollToBottom, reset: resetScroll } =
    useAutoScroll<HTMLDivElement>([visibleNodes]);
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

  // History-paging bookkeeping: scroll compensation for prepends /
  // window expansions, and a latch so the top sentinel cannot
  // cascade-load page after page during a single switch.
  const restoreHeightRef = useRef<number | null>(null);
  const pendingExpandRef = useRef(false);
  const sentinelLatchRef = useRef(false);

  // Session switch: fresh render window, pin-to-bottom re-armed
  // (the previous session's scrolled-up state made the new
  // transcript mount at the top and trip the sentinel), sentinel
  // disarmed until it has been seen out of view, stale scroll
  // compensation dropped.
  useEffect(() => {
    setAnchorKey(null);
    sentinelLatchRef.current = false;
    pendingExpandRef.current = false;
    restoreHeightRef.current = null;
    resetScroll();
  }, [activeId, resetScroll]);

  // Scrolled away from the bottom mid-stream: freeze the window top
  // by anchoring it, so tail-following does not drop the node being
  // read. Returning to the bottom re-enters tail mode.
  const prevAtBottomRef = useRef(atBottom);
  useEffect(() => {
    const was = prevAtBottomRef.current;
    prevAtBottomRef.current = atBottom;
    if (was === atBottom) return;
    if (atBottom) {
      setAnchorKey(null);
    } else {
      const topKey = visibleNodesRef.current[0]?.key;
      if (topKey) setAnchorKey(topKey);
    }
  }, [atBottom]);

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

  // Replay batches land in ONE commit, and their nodes carry
  // `at` = replay time — so isReplayOld() cannot recognise them and
  // every node mounted with a framer-motion fade-in during a switch
  // (100+ simultaneous animations = the visible freeze). Suppress
  // enter animation for batch arrivals; single live nodes animate.
  const prevVisibleCountRef = useRef(0);
  const suppressBatch = isBatchArrival(prevVisibleCountRef.current, visibleNodes.length);
  useEffect(() => {
    prevVisibleCountRef.current = visibleNodes.length;
  }, [visibleNodes]);

  const items = useMemo(
    () => renderItems(visibleNodes, retryLast, reduce, suppressBatch),
    [visibleNodes, retryLast, reduce, suppressBatch],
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
  // sentinel row) reveals older content in bounded chunks — first
  // from the already-loaded nodes (frontend window expansion), then
  // from the server (next page). Scroll position is preserved
  // across each reveal so the reading point doesn't jump.
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const loadOlderFromServer = useCallback(async () => {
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
    // The prepend lands hidden behind the render window; the
    // visible change is the follow-up expansion, which is when
    // scroll compensation must apply (see effect below).
    pendingExpandRef.current = true;
    const beforeLen = nodesRef.current.length;
    const sessionAtStart = activeIdRef.current;
    const anchorAtStart = anchorKeyRef.current;
    try {
      await adapter.loadOlderHistory?.();
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
      // Flush the prepend commit so nodesRef reflects it before
      // deciding whether a page actually landed. pendingExpand
      // stays true THROUGH the flush: the compensation effect must
      // skip (and keep its marker) for the hidden prepend commit,
      // then apply once for the expansion commit below.
      try {
        flushSync(() => {});
      } catch {
        /* no pending work to flush */
      }
      pendingExpandRef.current = false;
      if (activeIdRef.current === sessionAtStart) {
        if (nodesRef.current.length > beforeLen) {
          // Reveal one window chunk of the freshly prepended page.
          setAnchorKey(expandedAnchorKey(nodesRef.current, anchorAtStart, TRANSCRIPT_WINDOW));
        } else {
          // A failed/no-op load must not leave the compensation
          // marker armed: the next unrelated change would jump.
          restoreHeightRef.current = null;
        }
      }
    }
  }, [adapter, ref, state.historyHasMore, state.runStartedAt]);

  const expandOrLoadOlder = useCallback(async () => {
    const cur = nodesRef.current;
    const start = windowStartIndex(cur, anchorKeyRef.current, TRANSCRIPT_WINDOW);
    if (start > 0) {
      const el = ref.current;
      if (el) restoreHeightRef.current = el.scrollHeight;
      setAnchorKey(expandedAnchorKey(cur, anchorKeyRef.current, TRANSCRIPT_WINDOW));
      return;
    }
    await loadOlderFromServer();
  }, [ref, loadOlderFromServer]);

  // Scroll compensation for window expansions / page reveals.
  // Keyed on the RENDERED nodes: frontend-only reveals and server
  // prepends both change what is mounted above the viewport.
  useEffect(() => {
    if (pendingExpandRef.current) return;
    const el = ref.current;
    const prev = restoreHeightRef.current;
    if (el && prev !== null) {
      el.scrollTop += el.scrollHeight - prev;
      restoreHeightRef.current = null;
    }
  }, [visibleNodes, ref]);

  // Sentinel auto-load, latch-guarded: it fires only after the
  // sentinel has been seen OUT of view since the last trigger (or
  // mount). Without the latch, compensation puts the sentinel
  // right back at the viewport top after every page and the
  // observer cascade-loaded the entire history during a switch —
  // mounting thousands of nodes and freezing the window. The
  // sentinel button bypasses the latch (explicit user action).
  const showSentinel = hasHiddenOlder || state.historyHasMore || loadingOlder;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = ref.current;
    if (!sentinel || !root || !showSentinel) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (!entry.isIntersecting) {
          sentinelLatchRef.current = true;
          return;
        }
        if (!sentinelLatchRef.current) return;
        sentinelLatchRef.current = false;
        void expandOrLoadOlder();
      },
      { root, threshold: 0 },
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [ref, expandOrLoadOlder, showSentinel]);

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
            {showSentinel && (
              <div ref={sentinelRef} className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void expandOrLoadOlder()}
                  disabled={loadingOlder}
                  className="rounded-full border border-[var(--color-line)] px-3 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line-strong)] hover:text-[var(--color-secondary)] disabled:opacity-60"
                >
                  {loadingOlder
                    ? "加载中…"
                    : `上滑加载更早的消息（共 ${Math.max(state.historyTotal, nodes.length)} 条）`}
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
  explore: { verb: "委派探索", noun: "", measure: "次" },
  subagent: { verb: "委派子 Agent", noun: "", measure: "次" },
  send_message: { verb: "发送消息", noun: "", measure: "次" },
  interrupt_agent: { verb: "中断子 Agent", noun: "", measure: "次" },
  list_agents: { verb: "查看子 Agent", noun: "", measure: "次" },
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
 * Absolute deliverable paths mentioned in assistant prose. Files
 * written via bash/cp (or to directories outside the session
 * workspace) never produce a files node, so without this the turn
 * ends with the path as dead inline-code text and nothing to
 * preview. The render loop turns these into a card under the
 * message (deduped against real files nodes in the same turn).
 */
function proseDeliverablePaths(text: string): string[] {
  const re = /(?:[A-Za-z]:\\[^\s`"'<>|]+|\\\\[^\s`"'<>|]+)/g;
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const p = m[0].replace(/[。.,;:：、)）\]]+$/, "");
    if (p && isDeliverablePath(p)) out.add(p);
  }
  return [...out];
}

function sameFilePath(a: string, b: string): boolean {
  const norm = (p: string) =>
    p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  const na = norm(a);
  const nb = norm(b);
  return na === nb || na.endsWith("/" + nb) || nb.endsWith("/" + na);
}

/**
 * Render the timeline, collapsing long consecutive runs of tool/thinking
 * activity into one counting header row (click to expand the rows).
 */
function renderItems(
  nodes: ConversationNode[],
  retryLast: (node: ConversationNode) => void,
  reduce: boolean | null,
  suppressAnimation = false,
) {
  const noEnter = (at: number) => reduce || suppressAnimation || isReplayOld(at);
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
            initial={noEnter(rn.at) ? false : { opacity: 0 }}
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
          initial={noEnter(node.at) ? false : { opacity: 0 }}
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
        initial={noEnter(node.at) ? false : { opacity: 0 }}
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
    // Prose-mentioned deliverables (bash-written files, cross-workspace
    // paths) get a previewable card under the message when no real
    // files node in this turn segment already covers the path.
    if (node.kind === "assistant") {
      const prosePaths = proseDeliverablePaths(node.text);
      if (prosePaths.length) {
        const covered: string[] = [];
        for (let j = i + 1; j < nodes.length; j++) {
          const nd = nodes[j]!;
          if (nd.kind === "user") break;
          if (nd.kind === "files") covered.push(...nd.paths);
        }
        const extra = prosePaths.filter(
          (p) => !covered.some((c) => sameFilePath(p, c)),
        );
        if (extra.length) {
          items.push(
            <motion.div
              key={`${node.key}-prose-files`}
              initial={noEnter(node.at) ? false : { opacity: 0 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              className="-my-1"
            >
              <FilesCardList paths={extra} />
            </motion.div>,
          );
        }
      }
    }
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



