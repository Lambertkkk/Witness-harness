import { useEffect } from "react";

export interface Shortcut {
  /** Lower-case key, e.g. "k", "enter", "/". */
  key: string;
  /** Meta on macOS, Ctrl elsewhere — pass true for the platform "command". */
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
  handler: (e: KeyboardEvent) => void;
  /** Allow firing while a text field has focus. Defaults to false. */
  allowInInput?: boolean;
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

/** Global keyboard map. One listener for the whole app. */
export function useShortcuts(shortcuts: Shortcut[], enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      for (const s of shortcuts) {
        if (s.key.toLowerCase() !== e.key.toLowerCase()) continue;
        if (Boolean(s.mod) !== mod) continue;
        if (Boolean(s.shift) !== e.shiftKey) continue;
        if (Boolean(s.alt) !== e.altKey) continue;
        if (!s.allowInInput && isEditable(e.target)) continue;
        e.preventDefault();
        s.handler(e);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcuts, enabled]);
}

/** Platform-aware label for a shortcut hint: ⌘K vs Ctrl K. */
export const modLabel =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘"
    : "Ctrl";
