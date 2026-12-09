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
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
  }, []);

  useEffect(() => {
    if (!atBottom) return;
    const el = ref.current;
    if (!el) return;
    // Direct assignment avoids a smooth-scroll animation on every delta,
    // which would stutter while text is streaming.
    el.scrollTop = el.scrollHeight;
  }, [atBottom, ...deps]);

  const scrollToBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setAtBottom(true);
  }, []);

  return { ref, atBottom, onScroll, scrollToBottom };
}
