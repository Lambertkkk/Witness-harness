import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  readSync,
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type {
  Config,
  Event,
  Message,
  Seq,
  SessionId,
  TurnId,
  CallId,
  ToolCall,
} from "./types.js";
import { asSeq, asSessionId, asTurnId, asCallId } from "./types.js";

export type SessionSummary = {
  id: SessionId;
  file: string;
  createdAt: string;
  updatedAt?: string;
  model: string;
  provider?: string;
  title?: string;
  firstPrompt?: string;
  turnCount: number;
  /** Last thread/archive state wins (absent = not archived). */
  archived?: boolean;
  /** Cumulative input tokens across all turns (from usage/record events). */
  tokensIn: number;
  /** Cumulative output tokens across all turns. */
  tokensOut: number;
  /** Cumulative cached-input tokens across all turns. */
  tokensCached: number;
};

/**
 * Append-only event log. The log is the single source of truth; model-facing
 * messages are a *projection* of it, never the primary storage.
 *
 * Compaction/pruning uses `surface/replace` to MASK a region without deleting
 * the underlying events — so audit, resume, fork and eval replay all survive.
 */
const MAX_SESSION_CACHE = 500;
const sessionSummaryCache = new Map<
  string,
  { mtimeMs: number; summary: SessionSummary }
>();

const IS_TURN_EVENT = /^\s*\{(?:"seq":\d+,)?"type":"(?:turn\/start|turn\/user)"/;
const IS_TITLE_EVENT = /^\s*\{(?:"seq":\d+,)?"type":"thread\/title"/;
const IS_ARCHIVE_EVENT = /^\s*\{(?:"seq":\d+,)?"type":"thread\/archive"/;
const IS_USAGE_EVENT = /^\s*\{(?:"seq":\d+,)?"type":"usage\/record"/;
const IS_USER_EVENT = /^\s*\{(?:"seq":\d+,)?"type":"(?:item\/user|turn\/user)"/;

export class Session {
  readonly id: SessionId;
  readonly file: string;
  private events: Event[] = [];
  private nextSeqValue = 1;
  /** ADR 0045: deriveMessages() memo — invalidated on every append/mask. */
  private deriveCache: Message[] | undefined;

  private constructor(id: SessionId, file: string, events: Event[]) {
    this.id = id;
    this.file = file;
    this.events = events;
    this.nextSeqValue = events.length
      ? (events[events.length - 1]!.seq as number) + 1
      : 1;
  }

  /**
   * Cumulative usage + archive state computed from the already-loaded
   * events — same aggregation listDetailed applies to the scanned
   * head/tail, but with zero extra IO. Resume uses this instead of a
   * full directory scan (which made every cold switch pay for every
   * session file in the store).
   */
  usageTotals(): {
    tokensIn: number;
    tokensOut: number;
    tokensCached: number;
    archived: boolean;
  } {
    const byTurn = new Map<string, { input: number; output: number; cached: number }>();
    let archived = false;
    for (const e of this.events) {
      if (e.type === "usage/record") {
        const r = e as unknown as Record<string, unknown>;
        if (typeof r.turnId === "string") {
          byTurn.set(r.turnId, {
            input: typeof r.inputTokens === "number" ? r.inputTokens : 0,
            output: typeof r.outputTokens === "number" ? r.outputTokens : 0,
            cached: typeof r.cachedTokens === "number" ? r.cachedTokens : 0,
          });
        }
      } else if (e.type === "thread/archive") {
        archived = (e as unknown as Record<string, unknown>).archived === true;
      }
    }
    let tokensIn = 0;
    let tokensOut = 0;
    let tokensCached = 0;
    for (const u of byTurn.values()) {
      tokensIn += u.input;
      tokensOut += u.output;
      tokensCached += u.cached;
    }
    return { tokensIn, tokensOut, tokensCached, archived };
  }

  static create(cfg: Config): Session {
    mkdirSync(cfg.sessionsDir, { recursive: true });
    const id = asSessionId(randomUUID());
    const file = join(cfg.sessionsDir, `${id}.jsonl`);
    const s = new Session(id, file, []);
    s.appendMeta(cfg);
    return s;
  }

  static resume(cfg: Config, idOrPath: string): Session {
    const file = idOrPath.endsWith(".jsonl")
      ? idOrPath
      : join(cfg.sessionsDir, `${idOrPath}.jsonl`);
    if (!existsSync(file)) throw new Error(`找不到会话文件：${file}`);
    const events: Event[] = [];
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try {
        const parsed = JSON.parse(t) as Event;
        if (
          parsed &&
          typeof parsed === "object" &&
          typeof (parsed as any).type === "string"
        ) {
          events.push(parsed);
        }
      } catch {
        // Skip corrupted / truncated lines (e.g. from crash or power loss)
      }
    }
    if (!events.length) throw new Error(`会话文件为空或无有效事件：${file}`);
    const meta = events.find((e) => e.type === "thread/meta") as
      | Extract<Event, { type: "thread/meta" }>
      | undefined;
    const id = meta?.sessionId ?? (events[0] as any).sessionId;
    if (!id) throw new Error(`会话文件缺少 thread/meta 事件：${file}`);
    return new Session(id, file, events);
  }

  static listDetailed(cfg: Config): SessionSummary[] {
    if (!existsSync(cfg.sessionsDir)) return [];
    return readdirSync(cfg.sessionsDir)
      .filter((f) => f.endsWith(".jsonl"))
      .flatMap((f) => {
        const filePath = join(cfg.sessionsDir, f);
        try {
          const stat = statSync(filePath);
          const cached = sessionSummaryCache.get(filePath);
          if (cached && cached.mtimeMs === stat.mtimeMs) {
            return [cached.summary];
          }

          // Summary scan reads head (meta/title/first prompt) + tail
          // (archive toggles append at the end) instead of whole files —
          // session lists stay fast over hundreds of large logs.
          // Sizes tuned down: measured cold list over ~190 files was
          // ~0.5s; titles beyond the head fall back to firstPrompt.
          const HEAD_BYTES = 128 * 1024;
          const TAIL_BYTES = 32 * 1024;
          let lines: string[];
          if (stat.size <= HEAD_BYTES + TAIL_BYTES) {
            lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter((l) => l.trim());
          } else {
            const fd = openSync(filePath, "r");
            try {
              const head = Buffer.alloc(HEAD_BYTES);
              const headRead = readSync(fd, head, 0, HEAD_BYTES, 0);
              const tailStart = stat.size - TAIL_BYTES;
              const tail = Buffer.alloc(TAIL_BYTES);
              const tailRead = readSync(fd, tail, 0, TAIL_BYTES, tailStart);
              const headLines = head.subarray(0, headRead).toString("utf8").split(/\r?\n/);
              // First tail line is a partial write boundary — drop it.
              const tailLines = tail.subarray(0, tailRead).toString("utf8").split(/\r?\n/).slice(1);
              lines = [...headLines, ...tailLines].filter((l) => l.trim());
            } finally {
              closeSync(fd);
            }
          }
          if (!lines.length) return [];
          const first = JSON.parse(lines[0]!) as Extract<
            Event,
            { type: "thread/meta" }
          >;
          let title: string | undefined;
          let firstPrompt: string | undefined;
          let turnCount = 0;
          let archived = false;
          // usage/record snapshots are cumulative WITHIN a run; take the
          // last snapshot per turnId, then sum across turns for session totals.
          const usageByTurn = new Map<
            string,
            { input: number; output: number; cached: number }
          >();

          // Fast string scanning: only JSON.parse metadata and first prompt lines, avoid parsing heavy tool calls
          for (let i = 1; i < lines.length; i++) {
            const line = lines[i]!;
            if (IS_TURN_EVENT.test(line)) {
              turnCount++;
            }
            if (IS_TITLE_EVENT.test(line)) {
              try {
                const e = JSON.parse(line);
                if (e.type === "thread/title" && typeof e.title === "string") {
                  title = e.title;
                }
              } catch {}
            }
            if (IS_ARCHIVE_EVENT.test(line)) {
              try {
                const e = JSON.parse(line);
                if (e.type === "thread/archive") {
                  archived = e.archived === true;
                }
              } catch {}
            }
            if (IS_USAGE_EVENT.test(line)) {
              try {
                const e = JSON.parse(line);
                if (e.type === "usage/record" && typeof e.turnId === "string") {
                  usageByTurn.set(e.turnId, {
                    input: typeof e.inputTokens === "number" ? e.inputTokens : 0,
                    output: typeof e.outputTokens === "number" ? e.outputTokens : 0,
                    cached: typeof e.cachedTokens === "number" ? e.cachedTokens : 0,
                  });
                }
              } catch {}
            }
            if (!firstPrompt && IS_USER_EVENT.test(line)) {
              try {
                const e = JSON.parse(line);
                if (e.type === "item/user") {
                  if (typeof e.content === "string") {
                    firstPrompt = e.content.replace(/\s+/g, " ").trim();
                  } else if (Array.isArray(e.content)) {
                    const tb = (e.content as any[]).find(
                      (b) =>
                        b && b.type === "text" && typeof b.text === "string",
                    );
                    if (tb) firstPrompt = tb.text.replace(/\s+/g, " ").trim();
                  }
                } else if (typeof e.prompt === "string") {
                  firstPrompt = e.prompt.replace(/\s+/g, " ").trim();
                }
              } catch {}
            }
          }

          const updatedAt = new Date(stat.mtimeMs).toISOString();
          const summary: SessionSummary = {
            id: first.sessionId,
            file: filePath,
            createdAt: first.createdAt,
            updatedAt,
            model: first.model,
            provider: first.provider,
            title,
            firstPrompt,
            turnCount,
            archived,
            tokensIn: 0,
            tokensOut: 0,
            tokensCached: 0,
          };
          for (const u of usageByTurn.values()) {
            summary.tokensIn += u.input;
            summary.tokensOut += u.output;
            summary.tokensCached += u.cached;
          }

          if (sessionSummaryCache.size >= MAX_SESSION_CACHE) {
            const oldest = sessionSummaryCache.keys().next().value;
            if (oldest) sessionSummaryCache.delete(oldest);
          }
          sessionSummaryCache.set(filePath, { mtimeMs: stat.mtimeMs, summary });
          return [summary];
        } catch {
          return [];
        }
      })
      .sort((a, b) => {
        const diff = (b.updatedAt ?? b.createdAt).localeCompare(
          a.updatedAt ?? a.createdAt,
        );
        if (diff !== 0) return diff;
        return (b.createdAt || "").localeCompare(a.createdAt || "");
      });
  }

  static list(cfg: Config): SessionSummary[] {
    return Session.listDetailed(cfg);
  }

  /**
   * Resolve a query (1-based index, UUID prefix, or full ID) to a session summary.
   */
  static resolve(
    cfg: Config,
    query: string,
    sessions?: SessionSummary[],
  ): { target?: SessionSummary; error?: string } {
    const list = sessions ?? Session.listDetailed(cfg);
    const q = query.trim().toLowerCase();
    if (!q) return { error: "请提供会话序号或 ID 前缀" };

    if (/^\d+$/.test(q)) {
      const idx = parseInt(q, 10);
      if (idx >= 1 && idx <= list.length) {
        return { target: list[idx - 1] };
      }
      return {
        error: `序号超出会话范围 (1 ~ ${list.length})，输入 /sessions 查看列表`,
      };
    }

    const exact = list.find((s) => (s.id as string).toLowerCase() === q);
    if (exact) return { target: exact };

    const matches = list.filter((s) =>
      (s.id as string).toLowerCase().startsWith(q),
    );
    if (matches.length === 1) return { target: matches[0] };
    if (matches.length > 1) {
      return {
        error: `匹配到 ${matches.length} 个以 "${query}" 开头的会话，请输入更长的 ID 前缀`,
      };
    }

    return { error: `未找到匹配 "${query}" 的会话，输入 /sessions 查看列表` };
  }

  /** Delete sessions older than `maxAgeDays`. Returns number deleted. */
  static cleanup(cfg: Config, maxAgeDays = 30): number {
    if (!existsSync(cfg.sessionsDir)) return 0;
    const cutoff = Date.now() - maxAgeDays * 86400000;
    let deleted = 0;
    for (const f of readdirSync(cfg.sessionsDir)) {
      if (!f.endsWith(".jsonl")) continue;
      const path = join(cfg.sessionsDir, f);
      try {
        const stat = statSync(path);
        if (stat.mtimeMs < cutoff) {
          unlinkSync(path);
          deleted++;
        }
      } catch {
        /* skip */
      }
    }
    return deleted;
  }

  private appendMeta(cfg: Config): void {
    this.append({
      type: "thread/meta",
      sessionId: this.id,
      cwd: cfg.cwd,
      createdAt: new Date().toISOString(),
      provider: cfg.provider,
      model: cfg.model,
      contextWindow: cfg.contextWindow,
    } as Omit<Event, "seq"> as Event);
  }

  private lastSyncAt = 0;

  /** Append one event, assign seq, persist synchronously (crash-safe ordering). */
  append(event: Omit<Event, "seq">): Event {
    const full = { ...event, seq: asSeq(this.nextSeqValue++) } as Event;
    this.events.push(full);
    this.deriveCache = undefined;
    // Write + fsync, throttled to ~10/s: per-event fsync is a hard
    // latency tax on burst appends (tool batches), while a 100ms
    // coalescing window keeps power-loss exposure negligible for
    // session logs (the process-crash ordering guarantee — the one
    // that matters — holds regardless).
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, JSON.stringify(full) + "\n");
      const now = Date.now();
      if (now - this.lastSyncAt >= 100) {
        fsyncSync(fd);
        this.lastSyncAt = now;
      }
    } finally {
      closeSync(fd);
    }
    return full;
  }

  get all(): readonly Event[] {
    return this.events;
  }

  get lastSeq(): Seq {
    return asSeq(this.nextSeqValue - 1);
  }

  newTurnId(): TurnId {
    return asTurnId(randomUUID());
  }

  asCallId(raw: string): CallId {
    return asCallId(raw);
  }

  /**
   * Project the log into model-facing messages.
   *
   * `surface/replace` events mask [startSeq, endSeq] and substitute a single
   * user message carrying the summary. The original events remain in the log.
   *
   * IMPORTANT (DeepSeek thinking mode): assistant `reasoning_content` is carried
   * verbatim into every message, because requests carrying `tools` MUST pass back
   * the full reasoning chain or the API returns 400.
   */
  deriveMessages(uptoSeq = Number.POSITIVE_INFINITY): Message[] {
    if (uptoSeq === Number.POSITIVE_INFINITY && this.deriveCache) return this.deriveCache;
    const masks = this.events
      .filter(
        (e): e is Extract<Event, { type: "surface/replace" }> =>
          e.type === "surface/replace",
      )
      .sort((a, b) => (a.startSeq as number) - (b.startSeq as number));

    // A thread/rollback hides EVERYTHING after `atSeq` (append-only log keeps
    // the events for audit, but the model must not see them). Only the LAST
    // rollback is active, so repeated /undo keeps walking further back.
    const rollbacks = this.events.filter(
      (e): e is Extract<Event, { type: "thread/rollback" }> =>
        e.type === "thread/rollback",
    );
    const activeRollback = rollbacks.at(-1);
    const cutoff = Math.min(
      activeRollback ? (activeRollback.atSeq as number) : Number.POSITIVE_INFINITY,
      uptoSeq,
    );

    const isMasked = (seq: Seq): boolean =>
      (seq as number) > cutoff ||
      masks.some(
        (m) =>
          (seq as number) >= (m.startSeq as number) &&
          (seq as number) <= (m.endSeq as number),
      );

    const out: Message[] = [];
    // A `surface/replace` event is APPENDED, so its own `seq` sits at the end of
    // the log while startSeq..endSeq point at the region it replaces. Emitting
    // the summary when the loop reaches the event would place it after every
    // later turn — a timeline inversion (ADR 0028). Instead, emit each summary
    // the moment we reach the start of the region it masks, and skip the event
    // when we eventually get to it.
    const emittedMasks = new Set<number>();
    const emitMasksStartingAt = (seq: number): void => {
      for (const m of masks) {
        if ((m.startSeq as number) !== seq) continue;
        if (emittedMasks.has(m.seq as number)) continue;
        emittedMasks.add(m.seq as number);
        out.push({ role: "user", content: `[此前对话的摘要]\n${m.summary}` });
      }
    };

    for (const e of this.events) {
      if ((e.seq as number) > uptoSeq) break; // events are seq-ordered
      if ((e.seq as number) > cutoff) continue; // rolled back
      if ((e.seq as number) <= 1) continue; // thread/meta
      if (
        e.type === "turn/start" ||
        e.type === "turn/end" ||
        e.type === "request/header" ||
        e.type === "approval/request" ||
        e.type === "approval/decision" ||
        e.type === "inbox/splice" ||
        e.type === "thread/rollback" ||
        e.type === "thread/title" ||
        e.type === "thread/archive" ||
        e.type === "turn/checkpoint"
      )
        continue;
      if (e.type === "surface/replace") {
        // Already projected at its startSeq; emit only if that position never
        // existed in the log (e.g. the masked region starts at seq 1).
        if (!emittedMasks.has(e.seq as number)) {
          emittedMasks.add(e.seq as number);
          out.push({ role: "user", content: `[此前对话的摘要]\n${e.summary}` });
        }
        continue;
      }
      // Insert any summary that begins exactly here, BEFORE this event.
      emitMasksStartingAt(e.seq as number);
      if (isMasked(e.seq)) continue;

      switch (e.type) {
        case "item/user":
          out.push({ role: "user", content: e.content });
          break;
        case "item/assistant": {
          const msg: Extract<Message, { role: "assistant" }> = {
            role: "assistant",
            content: e.content,
          };
          if (e.reasoning_content !== undefined)
            msg.reasoning_content = e.reasoning_content;
          if (e.tool_calls?.length) msg.tool_calls = e.tool_calls;
          out.push(msg);
          break;
        }
        case "item/toolCall":
          // folded into item/assistant.tool_calls
          break;
        case "item/toolResult":
          out.push({
            role: "tool",
            tool_call_id: e.callId,
            content:
              e.images?.length
                ? [{ type: "text", text: e.content }, ...e.images]
                : e.content,
          });
          break;
      }
    }
    if (uptoSeq === Number.POSITIVE_INFINITY) this.deriveCache = out;
    return out;
  }

  /** Seq of the last completed turn end (0 = no completed turn yet). */
  lastCompletedSeq(): number {
    let seq = 0;
    for (const e of this.events) {
      if (e.type === "turn/end") seq = e.seq as number;
    }
    return seq;
  }

  /**
   * Messages of COMPLETED turns only — the fork-subagent seed.
   * The in-flight turn (whose tool call is delegating right now)
   * is excluded, including its user prompt and partial steps.
   */
  completedMessages(): Message[] {
    const upto = this.lastCompletedSeq();
    return upto > 0 ? this.deriveMessages(upto) : [];
  }

  /**
   * Tool calls that have no result yet (crash recovery). ADR 0044: only
   * consider calls that are still VISIBLE in the projection — a call hidden
   * by /undo or compaction must never get a fresh tool_result appended, or
   deriveMessages() would emit an orphan role:"tool" and every later request
   would 400.
   */
  pendingToolCalls(): { callId: CallId; name: string; args: string }[] {
    const masks = this.events.filter(
      (e): e is Extract<Event, { type: "surface/replace" }> =>
        e.type === "surface/replace",
    );
    const rollbacks = this.events.filter(
      (e): e is Extract<Event, { type: "thread/rollback" }> =>
        e.type === "thread/rollback",
    );
    const cutoff = rollbacks.length
      ? (rollbacks[rollbacks.length - 1]!.atSeq as number)
      : Number.POSITIVE_INFINITY;
    const visible = (seq: number): boolean =>
      seq <= cutoff &&
      !masks.some((m) => seq >= (m.startSeq as number) && seq <= (m.endSeq as number));

    const started = new Map<
      string,
      { callId: CallId; name: string; args: string; seq: number }
    >();
    const finished = new Set<string>();
    for (const e of this.events) {
      if (!visible(e.seq as number)) continue;
      if (e.type === "item/toolCall")
        started.set(e.callId as string, {
          callId: e.callId,
          name: e.name,
          args: e.args,
          seq: e.seq as number,
        });
      if (e.type === "item/toolResult") finished.add(e.callId as string);
    }
    return [...started.entries()]
      .filter(([k]) => !finished.has(k))
      .map(([, v]) => ({ callId: v.callId, name: v.name, args: v.args }));
  }

  /** Is the assistant message that issued this call hidden from projection? */
  isCallHidden(callId: CallId): boolean {
    const mask = this.events.find(
      (e): e is Extract<Event, { type: "surface/replace" }> =>
        e.type === "surface/replace" &&
        (e.startSeq as number) <= (e.endSeq as number) &&
        // An assistant carrying this call must exist inside the masked range.
        this.events.some(
          (a) =>
            (a.seq as number) >= (e.startSeq as number) &&
            (a.seq as number) <= (e.endSeq as number) &&
            a.type === "item/assistant" &&
            a.tool_calls?.some((c) => (c.id as string) === (callId as string)),
        ),
    );
    return !!mask;
  }

  /** Rough char-based token estimate used for compression triggering. */
  estimateChars(): number {
    let n = 0;
    for (const m of this.deriveMessages()) {
      if (typeof m.content === "string") n += m.content.length;
      else if (Array.isArray(m.content))
        for (const b of m.content) if (b.type === "text") n += b.text.length;
      if (m.role === "assistant") {
        n += m.reasoning_content?.length ?? 0;
        for (const c of m.tool_calls ?? [])
          n += c.arguments.length + c.name.length;
      }
    }
    return n;
  }
}

/** Convert a model tool call into our internal shape. */
export function toToolCalls(
  raw:
    | { id?: string; function?: { name?: string; arguments?: string } }[]
    | undefined,
): ToolCall[] | undefined {
  if (!raw?.length) return undefined;
  return raw.map((c) => ({
    id: asCallId(c.id ?? randomUUID()),
    name: c.function?.name ?? "",
    arguments: c.function?.arguments ?? "{}",
  }));
}
