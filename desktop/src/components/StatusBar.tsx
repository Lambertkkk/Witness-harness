import { useEffect, useState } from "react";
import { cn } from "../lib/cn";
import { formatElapsed } from "../lib/format";
import { useHarness } from "../state/store";

/**
 * Global status strip — always rendered at the shared foot height so the
 * three columns' feet stay aligned (grid constitution). Content: running
 * pulse + elapsed while a run is active; otherwise the local connection
 * state; a disconnect warning pins right whenever it coincides with a run.
 */
export function StatusBar() {
  const { state } = useHarness();
  const [, tick] = useState(0);

  const running = state.runStartedAt !== null;
  const disconnected = state.connection !== "open";

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  return (
    <div
      className="relative flex shrink-0 items-center gap-2 border-t border-[var(--color-line)] px-3 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]"
      style={{ height: "var(--col-foot-height)", background: "transparent" }}
    >
      {running ? (
        <>
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inset-0 animate-ping rounded-full bg-[var(--color-accent)] opacity-60" />
            <span className="absolute inset-0 rounded-full bg-[var(--color-accent)]" />
          </span>
          <span>运行中</span>
          <span className="font-code tabular-nums">
            {state.runStartedAt ? formatElapsed(state.runStartedAt, Date.now()) : "0:00"}
          </span>
          <ProgressLine />
        </>
      ) : (
        <>
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              state.connection === "open"
                ? "bg-[var(--color-success)]"
                : state.connection === "connecting"
                  ? "bg-[var(--color-warning)]"
                  : "bg-[var(--color-danger)]",
            )}
          />
          <span>
            {state.connection === "open"
              ? "本地服务已连接"
              : state.connection === "connecting"
                ? "正在连接本地服务"
                : "本地服务未连接"}
          </span>
        </>
      )}

      {running && disconnected && (
        <span className="ml-auto text-[var(--color-warning)]">连接已断开</span>
      )}
    </div>
  );
}

/** Indeterminate progress hairline pinned to the strip's top edge. */
function ProgressLine() {
  return (
    <div className="absolute inset-x-0 top-0 h-px overflow-hidden bg-[var(--color-elevated)]">
      <div className="h-full w-1/3 animate-[slide_1.4s_ease-in-out_infinite] bg-[var(--color-accent)]" />
      <style>{`
        @keyframes slide {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(400%); }
        }
      `}</style>
    </div>
  );
}
