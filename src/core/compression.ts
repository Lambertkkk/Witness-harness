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
   * Prune the oldest tool-result events until we're under budget.
   * Returns the mask event(s) appended, or [] if nothing to do.
   */
  compact(session: Session): Event[] {
    const events = session.all;
    // Candidate seqs: tool results that are not already masked.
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

    if (!resultSeqs.length) return [];

    // Keep the most recent 40% of tool results intact.
    const keepFrom = Math.floor(resultSeqs.length * 0.6);
    const toMask = resultSeqs.slice(0, Math.max(1, keepFrom));
    if (!toMask.length) return [];

    const startSeq = asSeq(toMask[0]!);
    const endSeq = asSeq(toMask[toMask.length - 1]!);
    const maskedCount = toMask.length;

    const summary =
      `[上下文裁剪] 已折叠 ${maskedCount} 条较早的工具结果以释放上下文空间。` +
      `原始事件仍保留在会话日志中，可用 read_file 读取 .harness/sessions 下的 JSONL 审计。` +
      `如需其中某条的完整内容，请重新执行对应工具或读取落盘文件。\n` +
      `（项目约定见 system prompt 的「项目约定」段落，始终有效。）`;

    return [
      session.append({
        type: "surface/replace",
        startSeq,
        endSeq,
        by: "prune",
        summary,
      } as Omit<Event, "seq"> as Event),
    ];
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
