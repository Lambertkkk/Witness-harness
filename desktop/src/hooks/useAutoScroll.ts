import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Keeps a scroll container pinned to the bottom while content streams in,
 * unless the user has scrolled up. Returns the "at bottom" flag so the shell
 * can show a jump-to-latest control.
 */
export function useAutoScroll<T extends HTMLElement>(deps: unknown[]) {
  const ref = useRef<T>(null);
  const [atBottom, setAtBottom] = useState(true);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    // A queued pin-frame must not yank the user back down after
    // they deliberately scrolled up into history.
    if (!nearBottom && pendingRef.current !== null) {
      cancelAnimationFrame(pendingRef.current);
      pendingRef.current = null;
    }
    setAtBottom(nearBottom);
  }, []);

  const pendingRef = useRef<number | null>(null);
  useEffect(() => {
    if (!atBottom) return;
    const el = ref.current;
    if (!el) return;
    // Coalesce bursts of streamed deltas into one scroll per frame:
    // reading scrollHeight on every token forces a layout each time,
    // which is what makes long reasoning/tool output stutter. The
    // pending frame reads the latest scrollHeight when it fires.
    if (pendingRef.current !== null) return;
    pendingRef.current = requestAnimationFrame(() => {
      pendingRef.current = null;
      el.scrollTop = el.scrollHeight;
    });
  }, [atBottom, ...deps]);

  useEffect(
    () => () => {
      if (pendingRef.current !== null) cancelAnimationFrame(pendingRef.current);
    },
    [],
  );

  const scrollToBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setAtBottom(true);
  }, []);

  /**
   * Re-arm pinning for a fresh container/session. Without this a
   * session switch inherits the previous session's atBottom=false:
   * the new transcript mounts at scrollTop 0, which both shows the
   * wrong end and trips the history sentinel into auto-loading
   * every older page during the switch.
   */
  const reset = useCallback(() => {
    setAtBottom(true);
  }, []);

  return { ref, atBottom, onScroll, scrollToBottom, reset };
}
