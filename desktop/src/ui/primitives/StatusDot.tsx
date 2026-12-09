import { cn } from "../../lib/cn";
import type { SessionStatus, ToolStatus } from "../../types/harness";

/**
 * L1 StatusDot — five states, 6px, desaturated.
 *
 * Status colour must never out-shout the accent: these dots are muted by
 * design so a running session reads as motion, not as a second brand colour.
 * Only `running` moves, and only as a slow opacity pulse.
 */

export type DotState =
  | "running"
  | "approval"
  | "failed"
  | "completed"
  | "archived";

const DOT: Record<DotState, { color: string; label: string }> = {
  running: { color: "var(--dot-running)", label: "运行中" },
  approval: { color: "var(--dot-approval)", label: "等待批准" },
  failed: { color: "var(--dot-failed)", label: "失败" },
  completed: { color: "var(--dot-completed)", label: "已完成" },
  archived: { color: "var(--dot-archived)", label: "已归档" },
};

const SESSION_TONE: Record<SessionStatus, DotState> = {
  idle: "completed",
  running: "running",
  awaiting_approval: "approval",
  completed: "completed",
  failed: "failed",
  archived: "archived",
};

const TOOL_TONE: Record<ToolStatus, DotState> = {
  running: "running",
  ok: "completed",
  failed: "failed",
  aborted: "approval",
};

export function StatusDot({
  state,
  status,
  toolStatus,
  size = 6,
  pulse = true,
  className,
}: {
  /** Direct state when the caller already knows it. */
  state?: DotState;
  /** Or derive from a session status. */
  status?: SessionStatus;
  /** Or from a tool status. */
  toolStatus?: ToolStatus;
  /** 6px by default; 8px only where the dot carries a whole row. */
  size?: number;
  /** Suppress the pulse where several dots animate at once. */
  pulse?: boolean;
  className?: string;
}) {
  const resolved: DotState =
    state ?? (status ? SESSION_TONE[status] : toolStatus ? TOOL_TONE[toolStatus] : "completed");
  const tone = DOT[resolved];
  const pulsing = pulse && resolved === "running";

  return (
    <span
      className={cn("relative inline-flex shrink-0", className)}
      style={{ width: size, height: size }}
      title={tone.label}
      aria-label={tone.label}
      role="img"
    >
      {pulsing && (
        <span
          aria-hidden
          className="absolute inset-0 animate-ping rounded-full opacity-40"
          style={{ background: tone.color }}
        />
      )}
      <span
        aria-hidden
        className="absolute inset-0 rounded-full"
        style={{ background: tone.color }}
      />
    </span>
  );
}

/** Tool rows use the same dot, one size down. */
export function ToolDot({ status, pulse = true }: { status: ToolStatus; pulse?: boolean }) {
  return <StatusDot toolStatus={status} size={6} pulse={pulse} />;
}

export function sessionStatusLabel(status: SessionStatus): string {
  return DOT[SESSION_TONE[status]].label;
}

export function dotLabel(state: DotState): string {
  return DOT[state].label;
}
