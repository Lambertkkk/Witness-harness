import type { Config, Event, Seq } from "./types.js";
import { asSeq } from "./types.js";
import type { Session } from "./session.js";

/**
 * Two-layer, zero-LLM-cost context management (ADR 0002 / D10).
 *
 * Layer 1 (spill) happens in tool result finalization, not here.
 * Layer 2 (prune) masks old tool-result regions via `surface/replace` —
 * the events stay in the log, only the derived projection is shortened.
 * Layer 3 (LLM summary) is deliberately NOT implemented in v0.1.
 *
 * Threshold is a fraction of the MODEL's contextWindow, never a hardcoded 92%.
 */
export class ContextManager {
  constructor(private cfg: Config) {}

  /** Estimate tokens with CJK/English/code weighting.
   *  English: ~4 chars/token; CJK: ~1.5 chars/token; code: ~3.5 chars/token. */
  estimateTokens(session: Session): number {
    const chars = session.estimateChars();
    // Heuristic: mix of English text, Chinese, and code
    // In practice, a session is ~40% English, ~30% code, ~30% CJK
    // Weighted average: ~2.5 chars/token is a reasonable middle ground
    return Math.ceil(chars / 2.5);
  }

  shouldCompact(session: Session): boolean {
    return (
      this.estimateTokens(session) >
      this.cfg.contextWindow * this.cfg.compactThreshold
    );
  }

  /**
   * Prune old tool-result regions until we're under budget.
   * CRITICAL: must not orphan tool_calls. Each masked toolResult is paired
   * with the assistant message that issued it. We mask [assistantSeq, toolResultSeq]
   * as a unit, never just the result alone.
   */
  compact(session: Session): Event[] {
    const events = session.all;
    const masks = events.filter((e) => e.type === "surface/replace") as Extract<
      Event,
      { type: "surface/replace" }
    >[];
    const isMasked = (s: number) =>
      masks.some(
        (m) => s >= (m.startSeq as number) && s <= (m.endSeq as number),
      );

    const resultSeqs = events
      .filter((e) => e.type === "item/toolResult" && !isMasked(e.seq as number))
      .map((e) => e.seq as number)
      .sort((a, b) => a - b);

    // Need at least 2 unmasked results to compress; never fold the sole remaining tool result.
    if (resultSeqs.length < 2) return [];

    // Keep the most recent 40% of tool results intact.
    const keepFrom = Math.max(1, Math.floor(resultSeqs.length * 0.6));
    const toMask = resultSeqs.slice(0, keepFrom);
    if (!toMask.length) return [];

    // CRITICAL: prune at ASSISTANT-GROUP granularity, never per result.
    // One assistant may issue N parallel tool_calls whose N results are
    // contiguous seqs. If the 60% cut lands inside such a group, masking only
    // part of the results still drags the issuing assistant into the masked
    // range (we always mask [assistant, result] together) — and the surviving
    // sibling result becomes an ORPHAN `role:'tool'` message with no matching
    // tool_call, which the API rejects with 400 on every later request.
    // So expand any touched group to ALL of its results.
    const assistantOfCall = new Map<string, number>(); // callId -> assistantSeq
    const groupResults = new Map<number, number[]>(); // assistantSeq -> result seqs
    for (const e of events) {
      if (e.type === "item/assistant") {
        for (const c of (e as Extract<Event, { type: "item/assistant" }>)
          .tool_calls ?? [])
          assistantOfCall.set(c.id as string, e.seq as number);
      }
      if (e.type === "item/toolResult") {
        const aSeq = assistantOfCall.get(
          (e as Extract<Event, { type: "item/toolResult" }>).callId as string,
        );
        if (aSeq !== undefined) {
          const list = groupResults.get(aSeq) ?? [];
          list.push(e.seq as number);
          groupResults.set(aSeq, list);
        }
      }
    }

    const maskSet = new Set<number>(toMask);
    for (const resultSeq of toMask) {
      const callId = (
        events.find((e) => e.seq === resultSeq) as Extract<
          Event,
          { type: "item/toolResult" }
        >
      ).callId as string;
      const aSeq = assistantOfCall.get(callId);
      if (aSeq !== undefined)
        for (const r of groupResults.get(aSeq) ?? []) maskSet.add(r);
    }

    // For each tool result to mask, find its issuing assistant message
    // so we mask [assistant, toolResult] together — never orphaning tool_calls.
    const ranges: { start: number; end: number }[] = [];
    for (const resultSeq of [...maskSet].sort((a, b) => a - b)) {
      const resultEvent = events.find((e) => e.seq === resultSeq) as Extract<
        Event,
        { type: "item/toolResult" }
      >;
      const assistantEvent = events.find(
        (e) =>
          e.type === "item/assistant" &&
          (e as any).tool_calls?.some((c: any) => c.id === resultEvent.callId),
      );
      const start = assistantEvent ? (assistantEvent.seq as number) : resultSeq;
      ranges.push({ start, end: resultSeq });
    }

    // Merge overlapping/adjacent ranges
    const merged = ranges.reduce(
      (acc, range) => {
        const last = acc[acc.length - 1];
        if (last && range.start <= last.end + 1) {
          last.end = Math.max(last.end, range.end);
        } else {
          acc.push({ ...range });
        }
        return acc;
      },
      [] as { start: number; end: number }[],
    );

    return merged.map((range) =>
      session.append({
        type: "surface/replace",
        startSeq: asSeq(range.start),
        endSeq: asSeq(range.end),
        by: "prune",
        summary: `[上下文裁剪] 已折叠较早的工具调用与结果以释放上下文空间。原始事件仍保留在会话日志中，可用 read_file 读取 .harness/sessions 下的 JSONL 审计。如需其中某条的完整内容，请重新执行对应工具或读取落盘文件。\n（项目约定见 system prompt 的「项目约定」段落，始终有效。）`,
      } as Omit<Event, "seq"> as Event),
    );
  }
}

/**
 * Loop detection: SHA-256 over (toolName, args, result) sliding window.
 * Ported from charmbracelet/crush's 81-line loop_detection.go (window=10, maxRepeats=5).
 */
export class LoopDetector {
  private window: string[] = [];
  constructor(private cfg: Config) {}

  async record(name: string, args: string, result: string): Promise<boolean> {
    const { createHash } = await import("node:crypto");
    const sig = createHash("sha256")
      .update(`${name}\0${args}\0${result.slice(0, 2000)}`)
      .digest("hex");
    this.window.push(sig);
    if (this.window.length > this.cfg.loopWindow) this.window.shift();
    const count = this.window.filter((s) => s === sig).length;
    return count >= this.cfg.loopMaxRepeats;
  }

  reset(): void {
    this.window = [];
  }
}
