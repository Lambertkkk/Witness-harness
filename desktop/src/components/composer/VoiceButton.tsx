import { LoaderCircle, Mic } from "lucide-react";
import { cn } from "../../lib/cn";
import type { VoicePhase } from "../../hooks/useVoiceInput";

/** Composer dictation toggle (mic). Recording pulses in the danger
 *  token; transcribing shows a spinner. */
export function VoiceButton({
  phase,
  onToggle,
}: {
  phase: VoicePhase;
  onToggle: () => void;
}) {
  const recording = phase === "recording";
  const transcribing = phase === "transcribing";
  const label = recording ? "停止录音并转写" : transcribing ? "转写中…" : "语音输入";
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={transcribing}
      aria-label={label}
      aria-pressed={recording}
      title={label}
      className={cn(
        "grid h-7.5 w-7.5 shrink-0 place-items-center rounded-full transition-colors duration-[var(--dur-fast)]",
        recording
          ? "animate-pulse bg-[var(--color-active)] text-[var(--color-del)]"
          : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)] disabled:pointer-events-none",
      )}
    >
      {transcribing ? (
        <LoaderCircle size={15} strokeWidth={1.5} aria-hidden className="animate-spin" />
      ) : (
        <Mic size={15} strokeWidth={1.5} aria-hidden />
      )}
    </button>
  );
}
