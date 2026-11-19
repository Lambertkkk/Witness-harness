import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  appendFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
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

/**
 * Append-only event log. The log is the single source of truth; model-facing
 * messages are a *projection* of it, never the primary storage.
 *
 * Compaction/pruning uses `surface/replace` to MASK a region without deleting
 * the underlying events — so audit, resume, fork and eval replay all survive.
 */
export class Session {
  readonly id: SessionId;
  readonly file: string;
  private events: Event[] = [];
  private nextSeqValue = 1;

  private constructor(id: SessionId, file: string, events: Event[]) {
    this.id = id;
    this.file = file;
    this.events = events;
    this.nextSeqValue = events.length
      ? (events[events.length - 1]!.seq as number) + 1
      : 1;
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
      events.push(JSON.parse(t) as Event);
    }
    if (!events.length) throw new Error(`会话文件为空：${file}`);
    const id = (events[0] as Extract<Event, { type: "thread/meta" }>).sessionId;
    return new Session(id, file, events);
  }

  static list(
    cfg: Config,
  ): { id: SessionId; file: string; createdAt: string; model: string }[] {
    if (!existsSync(cfg.sessionsDir)) return [];
    return readdirSync(cfg.sessionsDir)
      .filter((f) => f.endsWith(".jsonl"))
      .flatMap((f) => {
        try {
          const first = readFileSync(join(cfg.sessionsDir, f), "utf8")
            .split(/\r?\n/)
            .find((l) => l.trim());
          if (!first) return [];
          const e = JSON.parse(first) as Extract<
            Event,
            { type: "thread/meta" }
          >;
          return [
            {
              id: e.sessionId,
              file: join(cfg.sessionsDir, f),
              createdAt: e.createdAt,
              model: e.model,
            },
          ];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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

  /** Append one event, assign seq, persist synchronously (crash-safe ordering). */
  append(event: Omit<Event, "seq">): Event {
    const full = { ...event, seq: asSeq(this.nextSeqValue++) } as Event;
    this.events.push(full);
    appendFileSync(this.file, JSON.stringify(full) + "\n", "utf8");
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
  deriveMessages(): Message[] {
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
    const cutoff = activeRollback
      ? (activeRollback.atSeq as number)
      : Number.POSITIVE_INFINITY;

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
        e.type === "thread/title"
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
            content: e.content,
          });
          break;
      }
    }
    return out;
  }

  /** Tool calls that have no result yet (crash recovery). */
  pendingToolCalls(): { callId: CallId; name: string; args: string }[] {
    const started = new Map<
      string,
      { callId: CallId; name: string; args: string }
    >();
    const finished = new Set<string>();
    for (const e of this.events) {
      if (e.type === "item/toolCall")
        started.set(e.callId as string, {
          callId: e.callId,
          name: e.name,
          args: e.args,
        });
      if (e.type === "item/toolResult") finished.add(e.callId as string);
    }
    return [...started.entries()]
      .filter(([k]) => !finished.has(k))
      .map(([, v]) => v);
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
