import { resolve } from "node:path";
import type {
  Config,
  ContentBlock,
  ImageBlock,
  Event,
  StreamEvent,
  Message,
  ToolDef,
  ToolResult,
  CallId,
  TurnId,
  ApprovalDecision,
  ApprovalAnswer,
} from "./types.js";
import { asCallId } from "./types.js";
import type { Session } from "./session.js";
import { DeepSeekAdapter } from "../llm/deepseek.js";
import { buildSystemPrompt } from "./prompt.js";
import { ContextManager, LoopDetector } from "./compression.js";
import { UsageTracker } from "./usage.js";
import { buildTools, toolSummary } from "../tools/index.js";
import type { BrowserControlFn } from "../tools/browser.js";
import {
  buildExploreSubagentTool,
  buildSubagentTool,
  buildSubagentControlTools,
} from "../tools/subagent.js";
import {
  SubagentRegistry,
  formatSettlementNotice,
  resolveSubagentMaxDepth,
  type SubagentHost,
} from "./subagent.js";
import { makeToolContext, finalizeResult, confinePath } from "../tools/helpers.js";
import { redactSecrets } from "../tools/env.js";
import { ShadowRepo, writeShadowMarker } from "./checkpoint.js";
import { classifyFailure } from "./failure.js";
import { runVerificationCommand, formatDiagnosticOutput } from "./verification.js";

/**
 * Hard ceiling for model round-trips inside ONE turn. Long tasks legitimately
 * exceed it, so run() auto-continues the task as follow-up turns (ADR 0023):
 * before that, hitting the ceiling ended the run silently ("运行到一半就没下文").
 */
const MAX_STEPS = 100;
/** Auto-continuations after the step budget is exhausted; then stop visibly. */
const MAX_BUDGET_CONTINUES = 5;
/**
 * How many times a TEXT-ONLY turn may be nudged to keep going before we accept
 * that the model really is finished (ADR 0027). Two is enough to absorb the
 * common "narration turn, then the tool calls" pattern without looping forever.
 */
const MAX_TEXT_NUDGES = 2;

/**
 * Does this assistant text read like a promise of more work, rather than a
 * finished answer? Used to decide whether a text-only turn should be nudged
 * instead of ending the run (ADR 0027).
 *
 * Deliberately narrow: we look for an announcement of a NEXT step near the end
 * of the text. False negatives just mean the run stops (the old behaviour);
 * false positives would burn an extra request on a completed turn.
 */
export function looksUnfinished(text: string): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  // Only the tail matters: a closing "接下来我会…" is the signal, whereas an
  // earlier mention of a plan inside a long final report is not.
  const tail = t.slice(-200);
  const INTENT =
    /(接下来|下一步|下面(我)?(会|将)|现在(我)?(开始|去|来)|我(会|将|要|准备)(去|来)?(创建|写|改|实现|添加|运行|执行|检查|修复|继续)|让我(先|来)|then\s+i(?:'ll|\s+will)|next,?\s+i(?:'ll|\s+will)|i(?:'ll|\s+will)\s+now|let\s+me\s+(?:now\s+)?(?:create|write|implement|add|run|check|fix))/i;
  if (!INTENT.test(tail)) return false;
  // A closing question or an explicit "all done" means the model is handing
  // back. Anchored to the END of the tail: a mid-sentence "分析完成" is progress
  // ("analysis done, now let me…"), not a wrap-up.
  if (
    /(都(做)?完了|全部(完成|搞定)|已(经)?(全部)?完成[。！!]?\s*$|done[.!]?\s*$|finished[.!]?\s*$|anything\s+else\??\s*$|[？?]\s*$)/i.test(
      tail,
    )
  )
    return false;
  return true;
}

export type RunInput = {
  /** User prompt for this run. */
  prompt: string;
  /** Extra content blocks prepended to the FIRST user message (ADR 0017).
   *  Currently used for `file` blocks referencing DeepSeek-uploaded documents. */
  attachments?: ContentBlock[];
  /** Abort the whole run. */
  signal: AbortSignal;
  /**
   * Abort the whole run from inside the loop (ADR 0030).
   *
   * The loop only receives a read-only `signal`, so when the human answers
   * "cancel" at an approval prompt it cannot trip the controller itself. The
   * caller supplies this so a cancel actually stops the run instead of being
   * downgraded to a plain refusal that the model works around.
   */
  requestAbort?: () => void;
  /** One-shot approval answerer. */
  askApproval: (
    callId: CallId,
    name: string,
    reason: string,
    opts?: { scope?: string; turnId?: string },
  ) => Promise<ApprovalAnswer>;
  /** Queued user input while running (steering = next-step, follow-up = next-turn). */
  steering?: () => string | undefined;
  followUp?: () =>
    | string
    | { prompt: string; attachments?: ContentBlock[] }
    | undefined;
  /** Injected after each tool batch (used by --json consumers if needed). */
  onEvent?: (e: StreamEvent) => void;
  onTodos?: (todos: { content: string; status: string }[]) => void;
  /**
   * Retry mode: the SAME prompt is already in the log (an earlier attempt
   * failed). Do NOT append a duplicate `item/user` — just continue the last
   * user turn, so the model doesn't see the question twice.
   */
  resumeLastUserTurn?: boolean;
};

export type RunResult = {
  reason: "completed" | "aborted" | "error" | "budget";
  error?: string;
};

/** One loop = one or more turns. Each turn = one model request + tool batch. */
/** Result for a tool call that was never executed because the run aborted. */
function skippedResult(
  callId: string,
  why: string,
): { callId: CallId; ok: boolean; content: string } {
  return {
    callId: callId as CallId,
    ok: false,
    content: `[${why}] 该工具调用未执行。`,
  };
}

export class AgentLoop {
  private adapter: DeepSeekAdapter;
  readonly tools: ToolDef[];
  private systemPrompt: string;
  private context: ContextManager;
  private loopDetector: LoopDetector;
  /** True when the last "budget" came from the loop detector, not the step cap. */
  private budgetStuckInLoop = false;
  readonly usage = new UsageTracker();
  /** Shadow git repo for /undo workspace restore (ADR 0013). */
  readonly shadow: ShadowRepo;
  /** Files newly created by write_file in the current run (visibility only). */
  private createdFiles = new Set<string>();
  /** Files modified or created in the current run (for verification hooks). */
  private modifiedFiles = new Set<string>();
  /** Per-loop file mtime cache for Read-Before-Edit & staleness checks. */
  private readTimestamps = new Map<string, number>();
  /** Last real prompt_tokens reported by the API, used to trigger compaction accurately. */
  private lastPromptTokens: number | undefined;
  /** Number of times the Stop Hook verification gate has failed and re-opened the turn. */
  private verifyGateAttempts = 0;
  /** ADR 0035/0036: In-flight snapshot promise to guard concurrent modifying tools. */
  private snapshotPromise: Promise<string | undefined> | null = null;
  private maxSteps: number;
  private allowAutoContinue: boolean;
  /** Built delegation host handed to subagent tools (ADR 0050). */
  readonly subagentHost: SubagentHost;
  /** Current turn id for child-approval bridging (see constructor). */
  private approvalTurnId = "";
  /** Background-child settlement notices awaiting the next step. */
  private subagentNotices: string[] = [];
  /** ADR 0047: post-edit diagnostics run at most once every 10 seconds. */
  private lastDiagnosticAt = 0;

  /**
   * ADR 0035/0036: Lazy Copy-on-Write workspace checkpoint.
   * Defers shadow-git snapshot until the first modifying tool execution in a turn.
   * Concurrent tools in the same batch await the same in-flight snapshot promise.
   */
  private async ensureSnapshot(turnId: TurnId): Promise<string | undefined> {
    if (this.snapshotPromise) return this.snapshotPromise;
    this.snapshotPromise = (async () => {
      let commit: string | undefined;
      try {
        commit = (await this.shadow.snapshot(`turn ${turnId}`)) ?? undefined;
      } catch (e) {
        // ADR 0043: snapshot refused (e.g. workspace too large). Do NOT
        // proceed with a write — /undo could delete user files later.
        this.emit({
          type: "notice",
          level: "warn",
          message: `无法创建安全快照，已拒绝执行写操作：${(e as Error).message}`,
        });
        throw e;
      }
      if (commit) {
        this.session.append({
          type: "turn/checkpoint",
          turnId,
          workspaceCommit: commit,
        } as Omit<Event, "seq"> as Event);
      }
      return commit;
    })();
    return this.snapshotPromise;
  }

  constructor(
    private cfg: Config,
    private session: Session,
    extraTools: ToolDef[] = [],
    extraPromptSections: string[] = [],
    opts: {
      allowSubagent?: boolean;
      adapter?: DeepSeekAdapter;
      tools?: ToolDef[];
      maxSteps?: number;
      allowAutoContinue?: boolean;
      /** Desktop embedded-browser channel (browser_* tools). */
      browserControl?: BrowserControlFn;
      /** Register computer-use tools (desktop sessions). */
      computer?: boolean;
      /** Expert mode: append the expert prompt section (prompt-only
       *  difference from minimal mode; tools/permissions unchanged). */
      expert?: boolean;
      /** Delegation depth of THIS loop (0 = top-level). */
      subagentDepth?: number;
      /** Delegation host override (desktop passes its persistent
       *  registry + approval bridge; absent = loop-local defaults). */
      subagentHost?: SubagentHost;
    } = {},
  ) {
    this.maxSteps = opts.maxSteps ?? MAX_STEPS;
    this.allowAutoContinue = opts.allowAutoContinue ?? true;
    this.adapter =
      opts.adapter ?? new DeepSeekAdapter(cfg, { sessionId: session.id });
    this.adapter.onRetry = (attempt, maxRetries, delayMs, status) =>
      this.emit({ type: "retry", attempt, maxRetries, delayMs, status });
    // ADR 0016: server web tools require thinking mode (live-verified 400).
    // Warn once instead of failing the request.
    let warnedBuiltin = false;
    this.adapter.onBuiltinUnavailable = () => {
      if (warnedBuiltin) return;
      warnedBuiltin = true;
      this.emit({
        type: "notice",
        level: "warn",
        message:
          "内置联网工具需要思考模式，当前已关闭，本轮不会联网。用 /think on 开启后再试。",
      });
    };
    // Delegation host (ADR 0050): child loops inherit this loop's
    // adapter/browser/computer surface and extra tools. The default
    // approval bridge forwards to the CURRENT run's answerer with
    // this loop's turn id (hosts key stale-approval guards on it;
    // a child's own turn ids would be rejected as stale). The
    // desktop LiveSession overrides it (and the registry) so
    // approvals surface as cards in the parent session and
    // continuable children survive across turns.
    const providedHost = opts.subagentHost;
    this.subagentHost = {
      ...providedHost,
      adapter: opts.adapter ?? providedHost?.adapter,
      browserControl: opts.browserControl ?? providedHost?.browserControl,
      computer: opts.computer ?? providedHost?.computer,
      extraTools: providedHost?.extraTools ?? extraTools,
      depth: opts.subagentDepth ?? providedHost?.depth ?? 0,
      maxDepth: providedHost?.maxDepth ?? resolveSubagentMaxDepth(cfg),
      rootSessionId: providedHost?.rootSessionId ?? (session.id as string),
      askApproval:
        providedHost?.askApproval ??
        ((child, callId, name, reason, o) =>
          this.currentInput
            ? this.currentInput.askApproval(
                callId,
                name,
                `[子Agent「${child.description}」] ${reason}`,
                { ...o, turnId: this.approvalTurnId || o?.turnId },
              )
            : Promise.resolve({
                decision: "decline",
                feedback: "当前没有活动的运行，子 Agent 审批被拒绝。",
              } as ApprovalAnswer)),
      registry:
        providedHost?.registry ??
        new SubagentRegistry({
          onSettled: (entry) => {
            this.subagentNotices.push(formatSettlementNotice(entry));
          },
          onChildMessage: (entry, message) => {
            this.subagentNotices.push(`[子Agent ${entry.id} 发来消息]\n${message}`);
          },
        }),
    };
    this.tools = opts.tools
      ? [...opts.tools, ...extraTools]
      : [
          ...buildTools(cfg, {
            onTodos: (t) => this.currentInput?.onTodos?.(t),
            browserControl: opts.browserControl,
            computer: opts.computer,
          }),
          // ADR 0015/0050: delegation tools (explore + general
          // subagent + continuable controls). The depth cap is
          // enforced per call in the tools themselves, so child
          // loops still carry them but get an error result.
          ...(opts.allowSubagent === false
            ? []
            : [
                buildExploreSubagentTool(cfg, session, this.subagentHost),
                buildSubagentTool(cfg, session, this.subagentHost),
                ...buildSubagentControlTools(cfg, session, this.subagentHost),
              ]),
          ...extraTools,
        ];
    // Prefix-cache stability: the tool-definition block is part of the
    // request prefix DeepSeek caches. Registration order varies with
    // plugin/MCP availability and build grouping; sorting by name
    // makes the prefix byte-identical for a given tool SET regardless.
    this.tools.sort((a, b) => a.name.localeCompare(b.name));
    this.systemPrompt =
      buildSystemPrompt(cfg, this.tools, { expert: opts.expert }) +
      (extraPromptSections.length
        ? "\n\n" + extraPromptSections.join("\n\n")
        : "");
    this.context = new ContextManager(cfg);
    this.loopDetector = new LoopDetector(cfg);
    this.shadow = new ShadowRepo(cfg.workspaceRoot);
    writeShadowMarker(cfg.workspaceRoot);
  }

  private currentInput: RunInput | undefined;

  private emit(e: StreamEvent): void {
    this.currentInput?.onEvent?.(e);
  }

  /**
   * Approval callback for project-sourced verification hooks (ADR 0040).
   * Project hooks are gated at config load AND at execution; this is the
   * second gate. Explicit/env hooks are trusted to the same degree as the
   * invoking user's shell.
   */
  private async askVerificationApproval(
    reason: string,
    opts?: { scope?: string },
  ): Promise<{ decision: string }> {
    if (!this.currentInput) return { decision: "decline" };
    return this.currentInput.askApproval("call_verification" as CallId, "verify", reason, {
      scope: opts?.scope,
    });
  }

  /** Persist a cumulative usage snapshot so /status survives --resume. */
  private recordUsage(turnId: ReturnType<Session["newTurnId"]>): void {
    const s = this.usage.get();
    this.session.append({
      type: "usage/record",
      turnId,
      model: this.cfg.model,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      cachedTokens: s.cachedTokens,
      estimatedCost: s.estimatedCost,
    } as Omit<Event, "seq"> as Event);
  }

  /** Surface files the model created this run. Never deletes them. */
  private emitFilesCreated(): void {
    if (!this.createdFiles.size) return;
    this.emit({ type: "files_created", paths: [...this.createdFiles].sort() });
  }

  /** Build the model-facing messages: system + projected log. */
  private messages(): Message[] {
    return [
      { role: "system", content: this.systemPrompt },
      ...this.session.deriveMessages(),
    ];
  }

  private logHeader(permissionMode: Config["permissionMode"]): void {
    this.session.append({
      type: "request/header",
      provider: this.cfg.provider,
      model: this.cfg.model,
      tools: this.tools.map((t) => t.name),
      permissionMode,
    } as Omit<Event, "seq"> as Event);
  }

  async run(input: RunInput): Promise<RunResult> {
    // Background-child settlement notices drain as steering at the
    // next step boundary (only for loop-local registries; the
    // desktop host delivers them via its own session wake path).
    const hostSteering = input.steering;
    input = {
      ...input,
      steering: () => hostSteering?.() ?? this.subagentNotices.shift(),
    };
    this.currentInput = input;
    this.createdFiles.clear(); // per-run visibility, not persisted history
    this.modifiedFiles.clear();
    this.verifyGateAttempts = 0;
    this.lastDiagnosticAt = 0;
    const { signal } = input;
    this.emit({ type: "agent_start", sessionId: this.session.id });
    this.logHeader(this.cfg.permissionMode);

    // Recover unfinished tool calls from a previous crash.
    this.recoverPendingCalls();

    let prompt: string | undefined = input.prompt;
    let finalReason: RunResult["reason"] = "completed";
    let budgetContinues = 0;
    // On a retry the prompt already exists in the log; skip re-appending it.
    let skipUserAppend = input.resumeLastUserTurn === true;
    // Attachments ride on the first user message of each turn: the
    // run's initial prompt carries input.attachments; a queued
    // follow-up turn carries its own (desktop sends while running
    // queue with their attachments intact instead of dropping them).
    let pendingAttachments = input.attachments;
    let activeTurnId: ReturnType<Session["newTurnId"]> | undefined;

    try {
      while (prompt !== undefined) {
        if (signal.aborted) {
          finalReason = "aborted";
          break;
        }

        const turnId = this.session.newTurnId();
        activeTurnId = turnId;
        this.approvalTurnId = turnId;
        this.snapshotPromise = null;
        this.session.append({
          type: "turn/start",
          turnId,
          trigger: prompt === input.prompt ? "user" : "steer",
        } as Omit<Event, "seq"> as Event);
        if (skipUserAppend) {
          skipUserAppend = false; // only the first turn reuses the old message
        } else {
          // ADR 0017: attach document/image blocks to the turn's user message.
          const withAttachments = pendingAttachments?.length
            ? [...pendingAttachments, { type: "text" as const, text: prompt }]
            : prompt;
          pendingAttachments = undefined; // each turn carries its own, once
          this.session.append({
            type: "item/user",
            turnId,
            content: withAttachments,
          } as Omit<Event, "seq"> as Event);
        }
        this.emit({ type: "turn_start", turnId, prompt });

        const turn = await this.runTurn(turnId, signal);
        finalReason = turn;

        this.session.append({
          type: "turn/end",
          turnId,
          reason: finalReason,
        } as Omit<Event, "seq"> as Event);
        this.emit({ type: "turn_end", turnId, reason: finalReason });

        if (finalReason !== "completed") {
          // ADR 0023: the step budget is a guardrail, not a verdict. A long
          // task that exhausts MAX_STEPS keeps going as follow-up turns
          // ("继续") instead of dying silently mid-task — unless the loop
          // detector stopped it (auto-continuing a stuck loop makes it worse).
          if (
            finalReason === "budget" &&
            this.allowAutoContinue &&
            !this.budgetStuckInLoop &&
            !signal.aborted &&
            budgetContinues < MAX_BUDGET_CONTINUES
          ) {
            budgetContinues++;
            this.emit({
              type: "notice",
              level: "warn",
              message:
                `单轮步数预算已用完（${this.maxSteps} 步），自动继续未完成的任务` +
                `（${budgetContinues}/${MAX_BUDGET_CONTINUES}）`,
            });
            prompt = "继续";
            continue;
          }
          break;
        }

        // Steering (next-step) wins over follow-up (next-turn).
        // runTurn may already have returned "steer" by draining the buffer at a
        // step boundary; that is equivalent to what we detect here.
        const steered = input.steering?.();
        if (steered) {
          prompt = steered;
        } else {
          const fu = input.followUp?.();
          if (typeof fu === "string") {
            prompt = fu;
          } else if (fu) {
            prompt = fu.prompt;
            pendingAttachments = fu.attachments;
          } else {
            prompt = undefined;
          }
        }
        if (prompt)
          this.session.append({
            type: "inbox/splice",
            target: steered ? "next-step" : "next-turn",
            content: prompt,
          } as Omit<Event, "seq"> as Event);
      }
    } catch (e) {
      finalReason = "error";
      // ADR 0044: never leave a turn with a start but no end — resume would
      // have to guess whether pending calls were interrupted.
      if (activeTurnId) {
        this.session.append({
          type: "turn/end",
          turnId: activeTurnId,
          reason: "error",
          error: (e as Error).message,
        } as Omit<Event, "seq"> as Event);
      }
      this.emit({ type: "error", message: (e as Error).message });
      const info = classifyFailure(e);
      this.emit({
        type: "failure",
        kind: info.kind,
        message: info.message,
        advice: info.advice,
      });
      this.emitFilesCreated();
      this.emit({
        type: "agent_end",
        sessionId: this.session.id,
        reason: "error",
      });
      return { reason: "error", error: (e as Error).message };
    }

    this.emitFilesCreated();
    this.emit({
      type: "agent_end",
      sessionId: this.session.id,
      reason: finalReason,
    });
    return { reason: finalReason };
  }

  private recoverPendingCalls(): void {
    for (const p of this.session.pendingToolCalls()) {
      const hidden = this.session.isCallHidden(p.callId);
      const advice =
        p.name === "read_file" || p.name === "glob" || p.name === "grep" || p.name === "list_dir"
          ? "只读操作可安全重试。"
          : "写/执行类操作结果未知，请先确认当前状态再决定是否重试，避免二次破坏。";
      if (hidden) {
        // ADR 0044: the issuing assistant was compacted away. A role:"tool"
        // message here would have no parent and break the next request.
        this.session.append({
          type: "item/user",
          turnId: this.session.newTurnId(),
          content: `[TOOL_OUTCOME_UNKNOWN] 上次未完成的工具 ${p.name} 的结果未知（其发起消息已被压缩）。${advice}`,
        } as Omit<Event, "seq"> as Event);
        continue;
      }
      this.session.append({
        type: "item/toolResult",
        turnId: this.session.newTurnId(),
        callId: p.callId,
        ok: false,
        content:
          "Error: 该工具调用在上次进程退出前未完成，结果未知（TOOL_OUTCOME_UNKNOWN）。" + advice,
        meta: { code: "TOOL_OUTCOME_UNKNOWN" },
      } as Omit<Event, "seq"> as Event);
    }
  }

  /** One turn: request -> stream -> tool batch -> repeat until no tool calls. */
  private async runTurn(
    turnId: ReturnType<Session["newTurnId"]>,
    signal: AbortSignal,
  ): Promise<RunResult["reason"]> {
    let step = 0;
    this.budgetStuckInLoop = false;
    let lastBatchHadError = false;
    // Effort routing state: same-tool consecutive failures escalate,
    // sustained all-read batches downgrade (see routing below).
    let consecutiveFailures = 0;
    let lastFailedTool = "";
    let lastBatchAllRead = false;
    let readBatchStreak = 0;

    // Soft heartbeat: a single-line "still working" indicator so a slow model
    // or a long tool doesn't look like a frozen TUI. Emits `waiting` every 2s;
    // the renderer redraws ONE line (ADR 0023: measured as SILENCE — any chunk
    // or tool event resets the clock, so steady streaming never shows it).
    let lastActivity = Date.now();
    let phase: "stream" | "tool" = "stream";
    const heartbeat = setInterval(() => {
      this.emit({
        type: "waiting",
        waitedMs: Date.now() - lastActivity,
        phase,
      });
    }, 2000);
    const markPhase = (p: "stream" | "tool") => {
      phase = p;
      lastActivity = Date.now();
    };
    const touch = () => {
      lastActivity = Date.now();
    };
    const stopHeartbeat = () => clearInterval(heartbeat);

    /** How many times a text-only turn has been nudged to continue this run. */
    let nudges = 0;
    /** ADR 0045: stop retrying compaction when it makes no progress. */
    let compactionGaveUp = false;
    /** ADR 0045: bounded number of LLM summaries per run. */
    let compactionCalls = 0;

    try {
      while (step++ < this.maxSteps) {
        if (signal.aborted) return "aborted";

        // ADR 0045: hard token/cost ceiling. usage used to be display-only;
        // runaway tasks could issue 600 billable requests per user input.
        const u = this.usage.get();
        if (
          (this.cfg.maxRunTokens && u.totalTokens > this.cfg.maxRunTokens) ||
          (this.cfg.maxRunCostUsd && u.estimatedCost > this.cfg.maxRunCostUsd)
        ) {
          this.emit({
            type: "notice",
            level: "warn",
            message: `已达到本轮 token/费用上限（${u.totalTokens} tok / $${u.estimatedCost.toFixed(4)}），停止自动继续。`,
          });
          return "budget";
        }

        // Context compaction before each model request (uses real prompt_tokens when available).
        if (
          !compactionGaveUp &&
          compactionCalls < 3 &&
          this.context.shouldCompact(this.session, this.lastPromptTokens)
        ) {
          this.emit({
            type: "notice",
            level: "info",
            message: "上下文接近上限，正在压缩早期历史摘要…",
          });
          const before = this.context.estimateTokens(this.session);
          compactionCalls++;
          const masks = await this.context.compactWithLLM(
            this.session,
            this.adapter,
            signal,
            undefined,
            (cu) => {
              this.usage.record(
                this.cfg.model,
                cu.prompt_tokens,
                cu.completion_tokens,
                cu.cached_tokens,
              );
              this.recordUsage(turnId);
            },
          );
          const after = this.context.estimateTokens(this.session);
          if (masks.length === 0 || after >= before * 0.95) {
            compactionGaveUp = true;
            this.emit({
              type: "notice",
              level: "warn",
              message: "上下文压缩未能有效缩小历史，本轮不再重试。",
            });
          }
          this.lastPromptTokens = undefined;
        }

        markPhase("stream");

        // ADR 0036: Adaptive Phase-based Thinking (/think auto).
        // Step 1: full thinking for planning and problem decomposition.
        // Step 2+: intermediate execution steps minimize reasoning overhead.
        // Error / verification recovery: re-enable full thinking to diagnose and fix.
        let stepThinking = this.cfg.thinking;
        let stepReasoningEffort = this.cfg.reasoningEffort;
        if (this.cfg.thinking && this.cfg.thinkingMode === "auto") {
          const isFirstStep = step === 1;
          if (isFirstStep || lastBatchHadError || this.verifyGateAttempts > 0) {
            stepThinking = true;
            stepReasoningEffort = "high";
          } else {
            stepThinking = false;
            stepReasoningEffort = "low";
          }
        } else if (this.cfg.thinking && this.cfg.reasoningEffort === "high") {
          // Flash effort routing (default "high" is the auto tier):
          // planning/recovery steps get full effort, pure
          // locate/explore steps (previous batch all reads) drop to
          // low, repeated same-tool failures and verification
          // retries escalate to max. Explicit low/medium/max user
          // choices are respected verbatim (no routing).
          if (step === 1) {
            stepReasoningEffort = "high";
          } else if (this.verifyGateAttempts > 0 || consecutiveFailures >= 2) {
            stepThinking = true;
            stepReasoningEffort = "max";
          } else if (lastBatchHadError) {
            stepReasoningEffort = "high";
          } else if (lastBatchAllRead && readBatchStreak >= 2) {
            // Only sustained locating downgrades: the step right
            // after the FIRST read batch is usually the
            // decide-how-to-edit step and keeps full effort.
            stepReasoningEffort = "low";
          }
        }

        const stream = this.adapter.stream(
          this.messages(),
          this.tools,
          signal,
          { thinking: stepThinking, reasoningEffort: stepReasoningEffort },
        );
        let done: Awaited<ReturnType<typeof stream.next>> | undefined;
        let content = "";
        let reasoning: string | undefined;
        let toolCalls: { id: string; name: string; arguments: string }[] = [];
        const requestStart = Date.now();
        let firstTokenAt: number | undefined;

        let truncated = false;
        while (true) {
          const next = await stream.next();
          if (next.done) {
            done = next;
            break;
          }
          touch();
          const chunk = next.value;
          if (
            firstTokenAt === undefined &&
            (chunk.type === "text" || chunk.type === "reasoning")
          ) {
            firstTokenAt = Date.now();
          }
          switch (chunk.type) {
            case "text":
              content += chunk.delta;
              this.emit({ type: "text_delta", delta: chunk.delta });
              break;
            case "reasoning":
              reasoning = (reasoning ?? "") + chunk.delta;
              this.emit({ type: "reasoning_delta", delta: chunk.delta });
              break;
            case "tool_calls":
              toolCalls = chunk.calls;
              break;
            case "server_tool":
              // Server already executed it; just surface progress (ADR 0016).
              this.emit({
                type: "server_tool",
                kind: chunk.kind,
                action: chunk.action,
                detail: chunk.detail,
              });
              break;
            case "truncated":
              truncated = true;
              this.emit({
                type: "truncated",
                finishReason: chunk.finishReason,
              });
              break;
            case "done":
              break;
          }
        }
        const result = done?.value;
        if (result) {
          content = result.content ?? content;
          reasoning = result.reasoningContent ?? reasoning;
          toolCalls = result.toolCalls.length ? result.toolCalls : toolCalls;
          // Record token usage
          if (result.usage) {
            // ADR 0016: server web tool usage is billed separately; surface it.
            const stu = (
              result.usage as { server_tool_use?: Record<string, number> }
            ).server_tool_use;
            if (stu && this.currentInput) {
              const parts = Object.entries(stu)
                .filter(([, v]) => typeof v === "number" && v > 0)
                .map(([k, v]) => `${k}=${v}`);
              if (parts.length)
                this.emit({
                  type: "notice",
                  level: "info",
                  message: `服务端工具用量：${parts.join(" · ")}`,
                });
            }
            this.usage.record(
              this.cfg.model,
              result.usage.prompt_tokens ?? 0,
              result.usage.completion_tokens ?? 0,
              result.usage.prompt_tokens_details?.cached_tokens ??
                result.usage.prompt_cache_hit_tokens ??
                0,
            );
            if (result.usage.prompt_tokens) {
              this.lastPromptTokens = result.usage.prompt_tokens;
            }
            // ADR 0023: the API's own prompt_tokens is the real context size;
            // surface it so the header stops showing char-based estimates.
            this.emit({
              type: "usage",
              inputTokens: result.usage.prompt_tokens ?? 0,
              outputTokens: result.usage.completion_tokens ?? 0,
              cachedTokens:
                result.usage.prompt_tokens_details?.cached_tokens ??
                result.usage.prompt_cache_hit_tokens ??
                0,
              ...(firstTokenAt !== undefined
                ? { firstTokenMs: firstTokenAt - requestStart }
                : {}),
            });
            // Step-end reconciliation: clients assemble text from
            // deltas, and a lost delta anywhere downstream would
            // leave permanent holes. The authoritative full text
            // lets them overwrite the streaming block exactly.
            if (content) this.emit({ type: "text_final", text: content });
            if (reasoning) {
              this.emit({ type: "reasoning_final", text: reasoning });
            }
            this.recordUsage(turnId);
          }
          // ADR 0016: persist the server-generated conversation title.
          if (result.title) {
            this.session.append({
              type: "thread/title",
              title: result.title,
            } as Omit<Event, "seq"> as Event);
          }
        }

        // Persist the assistant message. reasoning_content MUST be stored verbatim.
        // The adapter already returns flat {id,name,arguments}; do NOT pass through
        // toToolCalls() (which expects OpenAI's nested function shape) — that would
        // silently produce name:"" and make LongCat reject the follow-up with
        // "Cannot resolve tool name for tool_call_id".
        // ADR 0044: de-duplicate call ids. Some gateways emit the same id for
        // parallel calls; the batch uses callId as its result-map key, so a
        // collision silently folded two results into one.
        const seenCallIds = new Set<string>();
        const internalCalls = toolCalls.map((c, i) => {
          let id = c.id || `call_${i}_${Math.random().toString(36).slice(2)}`;
          while (seenCallIds.has(id)) id = `${id}_${i}`;
          seenCallIds.add(id);
          return {
            id: asCallId(id),
            name: c.name,
            arguments: c.arguments || "{}",
          };
        });
        this.session.append({
          type: "item/assistant",
          turnId,
          content: content || null,
          ...(reasoning !== undefined ? { reasoning_content: reasoning } : {}),
          ...(internalCalls?.length ? { tool_calls: internalCalls } : {}),
          ...(truncated ? { truncated: true } : {}),
        } as Omit<Event, "seq"> as Event);

        // A text-only turn normally means the model is done. But models often
        // emit a progress narration ("I've read the files, now I'll create the
        // two components…") as its OWN turn, with the tool calls coming next.
        // Returning here made the harness look like it kept stopping midway
        // (ADR 0027).
        //
        // Only nudge when the text reads as UNFINISHED work: an announcement of
        // a next step with no tool call attached. A normal final answer ("done,
        // tests pass") must NOT be nudged, or we would burn extra requests on
        // every completed turn.
        //
        // ADR 0029: `looksUnfinished()` alone is the gate. Requiring
        // usedToolsThisRun as well left the worst case uncovered — on turn ONE
        // a model that answers a complex request with "好的，接下来我将创建 3 个
        // 模块…" and no tool call was still cut off immediately, because no tool
        // had run yet. The heuristic already ignores greetings and final
        // answers, so the extra condition only lost coverage.
        if (!toolCalls.length) {
          if (signal.aborted) return "aborted";
          if (nudges < MAX_TEXT_NUDGES && looksUnfinished(content)) {
            nudges++;
            this.session.append({
              type: "item/user",
              turnId,
              content:
                "继续。不要停下来汇报进度——直接执行下一步需要的工具调用，" +
                "直到任务真正完成。",
            } as Omit<Event, "seq"> as Event);
            this.emit({ type: "notice", level: "info", message: "继续执行…" });
            continue;
          }

          // ADR 0033: Stop Hook / Verification Gate
          const maxRetries = this.cfg.maxVerifyRetries ?? 2;
          if (
            this.cfg.verifyCommand &&
            this.modifiedFiles.size > 0 &&
            this.verifyGateAttempts < maxRetries &&
            !signal.aborted
          ) {
            this.emit({
              type: "verification_start",
              command: this.cfg.verifyCommand,
              kind: "gate",
            });
            this.emit({
              type: "notice",
              level: "info",
              message: `正在执行验证门禁：${this.cfg.verifyCommand}…`,
            });
            const vRes = await runVerificationCommand(
              this.cfg.verifyCommand,
              this.cfg.cwd,
              60_000,
              signal,
              {
                source: this.cfg.verifySource ?? "project",
                askApproval: (r, o) => this.askVerificationApproval(r, o),
              },
            );
            this.emit({
              type: "verification_end",
              command: this.cfg.verifyCommand,
              kind: "gate",
              ok: vRes.ok,
              durationMs: vRes.durationMs,
            });

            if (!vRes.ok) {
              this.verifyGateAttempts++;
              const formatted = formatDiagnosticOutput(vRes.output, 80);
              this.emit({
                type: "notice",
                level: "warn",
                message: `验证门禁未通过 (${this.verifyGateAttempts}/${maxRetries})，自动打回修复…`,
              });
              this.session.append({
                type: "item/user",
                turnId,
                content:
                  `【验证门禁未通过】在任务完成前执行了项目验证命令 \`${this.cfg.verifyCommand}\`，结果失败 (exit code: ${vRes.exitCode})。\n` +
                  `报错日志如下：\n\`\`\`\n${formatted}\n\`\`\`\n` +
                  `请仔细分析上述失败信息，直接使用工具修改修复代码，直到测试或检查通过。不要只在文本里解释。`,
              } as Omit<Event, "seq"> as Event);
              continue;
            } else {
              this.emit({
                type: "notice",
                level: "info",
                message: `✅ 项目验证门禁已通过 (${vRes.durationMs}ms)`,
              });
            }
          } else if (
            this.cfg.verifyCommand &&
            this.verifyGateAttempts >= maxRetries &&
            this.verifyGateAttempts > 0
          ) {
            // ADR 0047: never let a red build be reported as a clean success.
            this.emit({
              type: "notice",
              level: "warn",
              message: `验证门禁在 ${maxRetries} 次重试后仍未通过，已停止自动修复（请手动检查）。`,
            });
          }

          return "completed";
        }

        // Log started (two-phase: crash recovery depends on it).
        for (const c of internalCalls) {
          this.session.append({
            type: "item/toolCall",
            turnId,
            callId: c.id,
            name: c.name,
            args: c.arguments,
            started: true,
          } as Omit<Event, "seq"> as Event);
        }

        markPhase("tool");
        const batch = await this.executeBatch(internalCalls, turnId, signal);
        lastBatchHadError = batch.some((r) => !r.ok);
        // Effort-routing bookkeeping: same-tool consecutive failures
        // escalate; an all-read batch marks the next step as locating.
        {
          const nameByCallId = new Map(internalCalls.map((c) => [c.id, c.name]));
          const failedNames = batch
            .filter((r) => !r.ok)
            .map((r) => nameByCallId.get(r.callId) ?? "");
          const firstFailed = failedNames[0] ?? "";
          if (firstFailed && firstFailed === lastFailedTool) {
            consecutiveFailures++;
          } else if (firstFailed) {
            consecutiveFailures = 1;
            lastFailedTool = firstFailed;
          } else {
            consecutiveFailures = 0;
            lastFailedTool = "";
          }
          const registry = new Map(this.tools.map((t) => [t.name, t]));
          lastBatchAllRead =
            internalCalls.length > 0 &&
            internalCalls.every((c) => registry.get(c.name)?.category === "read");
          readBatchStreak = lastBatchAllRead ? readBatchStreak + 1 : 0;
        }
        for (const r of batch) {
          this.session.append({
            type: "item/toolResult",
            turnId,
            callId: r.callId,
            ok: r.ok,
            content: r.content,
            ...(r.images?.length ? { images: r.images } : {}),
            ...(r.meta ? { meta: r.meta } : {}),
          } as Omit<Event, "seq"> as Event);
        }

        if (signal.aborted) return "aborted";
        if (batch.some((r) => r.loopDetected)) {
          // A stuck tool loop must NOT be auto-continued by run().
          this.budgetStuckInLoop = true;
          return "budget"; // run() will write turn/end
        }

        // Live steering: before the next model request in the SAME turn, drain the
        // steering buffer for a next-step correction. This is what lets the user
        // type mid-run and have it injected immediately (P2), instead of only after
        // the whole turn completes.
        const live = this.currentInput?.steering?.();
        if (live) {
          this.session.append({
            type: "inbox/splice",
            target: "next-step",
            content: live,
          } as Omit<Event, "seq"> as Event);
          // Push the correction into the model-facing history so the next request
          // in this turn sees it.
          this.session.append({
            type: "item/user",
            turnId,
            content: live,
          } as Omit<Event, "seq"> as Event);
        }
        // else: loop continues -> next model request with tool results in history
      }
      return "budget";
    } finally {
      stopHeartbeat();
    }
  }

  private async executeBatch(
    calls: { id: string; name: string; arguments: string }[],
    turnId: ReturnType<Session["newTurnId"]>,
    signal: AbortSignal,
  ): Promise<
    {
      callId: CallId;
      ok: boolean;
      content: string;
      images?: ImageBlock[];
      meta?: Record<string, unknown>;
      loopDetected?: boolean;
    }[]
  > {
    const registry = new Map(this.tools.map((t) => [t.name, t]));
    const out: {
      callId: CallId;
      ok: boolean;
      content: string;
      images?: ImageBlock[];
      meta?: Record<string, unknown>;
      loopDetected?: boolean;
    }[] = [];

    // Execute in the ASSISTANT'S SOURCE ORDER (ADR 0026) — see the loop after
    // `runOne` is defined. The old code split every parallel tool out first and
    // ran the serial ones afterwards, which reordered the model's intent.

    const runOne = async (
      c: { id: string; name: string; arguments: string },
      callSignal: AbortSignal,
      abortCall: () => void,
    ): Promise<(typeof out)[number]> => {
      const callId = asCallId(c.id);
      // ADR 0042: a tool that has not started yet must never start after a
      // cancel landed — the outer batch only checked between chunks.
      if (callSignal.aborted)
        return { callId, ok: false, content: "[运行已取消] 该工具调用未执行。" };
      const tool = registry.get(c.name);
      if (!tool) {
        return {
          callId,
          ok: false,
          content: `Error: 未知工具 ${c.name}。可用工具：${[...registry.keys()].join(", ")}`,
        };
      }
      let args: unknown;
      try {
        args = JSON.parse(c.arguments || "{}");
      } catch {
        return {
          callId,
          ok: false,
          content: `Error: 工具参数不是合法 JSON：${c.arguments.slice(0, 200)}`,
        };
      }

      this.emit({
        type: "tool_start",
        callId,
        name: c.name,
        args: c.arguments,
      });

      // ADR 0023 附录（D91）：工具超时时钟在 HITL 确认等待期间必须停走。
      // 否则没人应答的确认会在 5 分钟后被算成「工具超时」，把长任务拖死
      // （真实会话 seq 73-74：等确认 → 300s 超时 → 模型误判 bash 环境坏了）。
      const timeoutMs =
        c.name === "explore" || c.name === "subagent"
          ? Math.max(this.cfg.toolTimeoutMs, 10 * 60_000)
          : this.cfg.toolTimeoutMs;
      let remaining = timeoutMs;
      let timer: NodeJS.Timeout | undefined;
      let tickStart = Date.now();
      let clockStopped = false;
      let rejectTimeout: ((e: Error) => void) | undefined;
      const armTimer = (): void => {
        if (clockStopped) return;
        tickStart = Date.now();
        timer = setTimeout(
          () => {
            clockStopped = true;
            // ADR 0042: abort the underlying tool too — otherwise a runaway
            // sub-agent keeps billing after the harness gave up on it.
            abortCall();
            rejectTimeout?.(new Error(`工具 ${c.name} 超时（${timeoutMs}ms）`));
          },
          Math.max(1, remaining),
        );
        timer.unref();
      };
      const pauseClock = (): void => {
        if (clockStopped || timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
        remaining = Math.max(1, remaining - (Date.now() - tickStart));
      };
      const resumeClock = (): void => {
        if (clockStopped || timer !== undefined) return;
        armTimer();
      };

      const askApproval = async (
        reason: string,
        opts?: { scope?: string },
      ): Promise<ApprovalAnswer> => {
        this.emit({ type: "approval_request", callId, name: c.name, reason });
        this.session.append({
          type: "approval/request",
          callId,
          name: c.name,
          reason,
        } as Omit<Event, "seq"> as Event);
        // D91: the human's decision time is not tool work time.
        pauseClock();
        const ans = await this.currentInput!.askApproval(
          callId,
          c.name,
          reason,
          { ...opts, turnId },
        ).finally(resumeClock);
        // 'accept_session' is a CLI-level convenience (D21); downstream the
        // authorization is identical to a one-shot accept.
        this.session.append({
          type: "approval/decision",
          callId,
          decision:
            ans.decision === "accept_session"
              ? "accept_session"
              : ans.decision === "accept"
                ? "accept"
                : ans.decision === "cancel"
                  ? "cancel"
                  : "decline",
          ...(ans.feedback ? { feedback: ans.feedback } : {}),
        } as Omit<Event, "seq"> as Event);
        // ADR 0030: "cancel" aborts the whole run, not just this tool call.
        // Previously it returned false like a plain decline, so the model kept
        // proposing alternatives while the user was trying to stop it.
        if (ans.decision === "cancel") this.currentInput?.requestAbort?.();
        return ans;
      };

      const ctx = makeToolContext(
        this.cfg,
        callSignal,
        askApproval,
        undefined,
        (path) => {
          this.createdFiles.add(path);
          this.modifiedFiles.add(path);
        },
        (e) => this.emit(e),
        this.readTimestamps,
      );
      let res: ToolResult;
      try {
        // ADR 0015: `explore` runs a whole child loop (many steps), so the
        // normal per-tool timeout would kill it mid-way — hence the generous
        // ceiling computed above. D91: the clock pauses during confirmations.
        const timeoutPromise = new Promise<ToolResult>((_, rej) => {
          rejectTimeout = rej;
          armTimer();
        });
        try {
          // ADR 0035: Lazy Copy-on-Write snapshot before first modifying tool
          if (callSignal.aborted) throw new Error("运行已取消");
          if (
            tool.category === "write" ||
            tool.name === "run_script" ||
            tool.name === "bash"
          ) {
            await this.ensureSnapshot(turnId);
          }
          if (callSignal.aborted) throw new Error("运行已取消");
          res = await Promise.race([
            Promise.resolve(tool.execute(args, ctx)),
            timeoutPromise,
          ]);
          if (!res.isError) {
            if (res.details?.path) this.modifiedFiles.add(String(res.details.path));
            else if (tool.category === "write") {
              const p = (args as { path?: string })?.path;
              if (p) this.modifiedFiles.add(p);
            } else if (tool.name === "bash" || tool.name === "run_script") {
              for (const cf of this.shadow.changedFiles()) {
                this.modifiedFiles.add(cf);
              }
            }
          }
        } finally {
          if (timer) clearTimeout(timer);
        }
      } catch (e) {
        res = { content: `Error: ${(e as Error).message}`, isError: true };
      }

      // Size policy on any tool result (spill / failure truncation).
      // ADR 0045: single choke point for secret redaction. Not every tool
      // calls redactSecrets (read_file/grep/MCP used to leak keys verbatim
      // into the model context and the session JSONL).
      const safeContent = redactSecrets(res.content);
      let finalized: ToolResult;
      try {
        finalized = finalizeResult(
          safeContent,
          this.cfg,
          !!res.isError,
          c.name,
        );
      } catch (e) {
        // ADR 0047: a failed spill (disk full / EPERM) must not crash the
        // whole run — degrade to a head/tail excerpt instead.
        const max = this.cfg.toolResultMaxChars;
        finalized = {
          content: `[spill 失败: ${(e as Error).message}]\n${safeContent.slice(0, Math.floor(max * 0.6))}\n…\n${safeContent.slice(-Math.floor(max * 0.3))}`,
          isError: true,
        };
      }
      const content = finalized.content;
      const ok = !res.isError && !finalized.isError;
      const meta = { ...(res.details ?? {}), ...(finalized.details ?? {}) };

      // ADR 0028: a sub-agent bills against its OWN UsageTracker, so its spend
      // never reached /status. Fold it in as soon as the tool reports back.
      const childUsage = meta.subagentUsage as
        import("./usage.js").UsageStats | undefined;
      if (childUsage) this.usage.merge(childUsage);

      const loopDetected = await this.loopDetector.record(
        c.name,
        c.arguments,
        content,
      );
      this.emit({
        type: "tool_end",
        callId,
        name: c.name,
        ok,
        summary: toolSummary(c.name, { content, isError: !ok }, this.cfg),
        ...(typeof meta.linesAdded === "number" ? { linesAdded: meta.linesAdded } : {}),
        ...(typeof meta.linesRemoved === "number"
          ? { linesRemoved: meta.linesRemoved }
          : {}),
      });

      return {
        callId,
        ok,
        content,
        ...(res.images?.length ? { images: res.images } : {}),
        ...(Object.keys(meta).length ? { meta } : {}),
        loopDetected,
      };
    };

    // Execute in the ASSISTANT'S SOURCE ORDER (ADR 0026).    //
    // The previous split — every parallel tool first, then every serial tool —
    // reordered the model's intent. For
    //   [write_file(config.json) /*serial*/, read_file(config.json) /*parallel*/]
    // the read ran BEFORE the write, so it saw stale or absent data. Order is
    // causality here: keep the source sequence and only batch CONSECUTIVE
    // parallel tools together.
    const isParallel = (c: { name: string }) =>
      registry.get(c.name)?.parallel !== false;

    // ADR 0042: one AbortController per tool call. The parent signal aborts
    // every in-flight call; a per-call timeout aborts only its own tool. The
    // controller is what we pass to makeToolContext, so bash/run_script/
    // explore/subagent actually stop instead of continuing in the background.
    const invoke = (c: { id: string; name: string; arguments: string }) => {
      const ctl = new AbortController();
      const onParentAbort = () => ctl.abort();
      if (signal.aborted) ctl.abort();
      else signal.addEventListener("abort", onParentAbort, { once: true });
      return runOne(c, ctl.signal, () => ctl.abort()).finally(() =>
        signal.removeEventListener("abort", onParentAbort),
      );
    };

    for (let i = 0; i < calls.length;) {
      // ADR 0031: stop the moment the run is aborted.
      //
      // A `cancel` at an approval prompt aborts the signal, but this loop had no
      // check: after the refused call the remaining tools in the SAME batch still
      // ran, so write_file / rm kept mutating the workspace after the user had
      // explicitly stopped the task.
      if (signal.aborted) {
        for (const rest of calls.slice(i))
          out.push(skippedResult(rest.id as string, "运行已取消"));
        break;
      }
      const head = calls[i]!;
      if (!isParallel(head)) {
        out.push(await invoke(head));
        i++;
        continue;
      }
      // Gather a run of consecutive parallel calls.
      let j = i;
      while (j < calls.length && isParallel(calls[j]!)) j++;
      const run = calls.slice(i, j);

      // ADR 0036: Path-bucketed concurrency.
      // Calls targeting the SAME file path must run sequentially in source order.
      // Calls targeting DIFFERENT paths (or path-independent tools) run in parallel.
      const FILE_OPS = new Set(["read_file", "write_file", "edit_file"]);
      const getCallTargetPath = (c: {
        name: string;
        arguments: string;
      }): string | null => {
        if (!FILE_OPS.has(c.name)) return null;
        try {
          const parsed = JSON.parse(c.arguments || "{}");
          if (typeof parsed.path === "string" && parsed.path.trim()) {
            const abs = confinePath(parsed.path.trim(), this.cfg, {
              allowSensitive: true,
            });
            return process.platform === "win32" ? abs.toLowerCase() : abs;
          }
        } catch {
          try {
            const parsed = JSON.parse(c.arguments || "{}");
            if (typeof parsed.path === "string" && parsed.path.trim()) {
              const abs = resolve(this.cfg.cwd, parsed.path.trim());
              return process.platform === "win32" ? abs.toLowerCase() : abs;
            }
          } catch {
            // ignore
          }
        }
        return null;
      };

      const pathChains = new Map<string, Promise<unknown>>();
      const chunkSize = Math.max(1, this.cfg.maxParallelToolCalls);
      for (let k = 0; k < run.length; k += chunkSize) {
        if (signal.aborted) break;
        const chunk = run.slice(k, k + chunkSize);
        const rs = await Promise.all(
          chunk.map(async (c) => {
            const targetPath = getCallTargetPath(c);
            if (!targetPath) return invoke(c);
            const prev = pathChains.get(targetPath) ?? Promise.resolve();
            const current = prev.then(() => invoke(c));
            pathChains.set(targetPath, current.catch(() => {}));
            return current;
          }),
        );
        for (const c of chunk) {
          const r = rs.find((x) => (x.callId as string) === c.id);
          if (r) out.push(r);
        }
      }
      // Anything in this run that never got executed must still be reported.
      if (signal.aborted) {
        const done = new Set(out.map((r) => r.callId as string));
        for (const c of run)
          if (!done.has(c.id as string))
            out.push(skippedResult(c.id as string, "运行已取消"));
      }
      i = j;
    }

    // Restore assistant source order across the whole batch.
    const byId = new Map(out.map((r) => [r.callId as string, r]));

    // ADR 0033: Batch-Tail Diagnostics Hook
    const hasSuccessfulWrite = calls.some((c) => {
      const tool = registry.get(c.name);
      const res = byId.get(c.id);
      return tool?.category === "write" && res?.ok;
    });

    if (
      hasSuccessfulWrite &&
      this.cfg.postEditCommand &&
      !signal.aborted &&
      this.modifiedFiles.size > 0 &&
      Date.now() - this.lastDiagnosticAt > 10_000
    ) {
      this.lastDiagnosticAt = Date.now();
      this.emit({
        type: "verification_start",
        command: this.cfg.postEditCommand,
        kind: "diagnostic",
      });
      const diag = await runVerificationCommand(
        this.cfg.postEditCommand,
        this.cfg.cwd,
        15_000,
        signal,
        {
          source: this.cfg.verifySource ?? "project",
          askApproval: (r, o) => this.askVerificationApproval(r, o),
        },
      );
      this.emit({
        type: "verification_end",
        command: this.cfg.postEditCommand,
        kind: "diagnostic",
        ok: diag.ok,
        durationMs: diag.durationMs,
      });

      if (!diag.ok && diag.output) {
        const lastWriteCall = [...calls]
          .reverse()
          .find((c) => registry.get(c.name)?.category === "write");
        if (lastWriteCall) {
          const targetRes = byId.get(lastWriteCall.id);
          if (targetRes) {
            const formatted = formatDiagnosticOutput(diag.output, 60);
            targetRes.content += `\n\n⚠️ [Post-Edit 增量诊断警告]: 执行 \`${this.cfg.postEditCommand}\` 检测到异常：\n\`\`\`\n${formatted}\n\`\`\`\n请在下一步中修复该问题。`;
          }
        }
      }
    }

    return calls
      .map((c) => byId.get(c.id))
      .filter((r): r is (typeof out)[number] => !!r);
  }
}
