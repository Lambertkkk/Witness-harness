import { useRef, useState } from "react";

const KEY = "witness:prompt-history";
const MAX = 50;

function load(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * ↑/↓ prompt recall, shared by both composers (only one is mounted at a
 * time). History persists across sessions in localStorage, newest first.
 * `recall(-1, current)` walks older, `recall(1, current)` walks newer and
 * finally restores the draft that was in the box when navigation started.
 * Returns null when there is nothing to show (caller keeps its value).
 */
export function usePromptHistory() {
  const [history, setHistory] = useState<string[]>(load);
  const [navIndex, setNavIndex] = useState<number | null>(null);
  const draftRef = useRef("");

  const push = (text: string) => {
    const t = text.trim();
    if (!t) return;
    setHistory((prev) => {
      const next = [t, ...prev.filter((x) => x !== t)].slice(0, MAX);
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* storage may be unavailable */
      }
      return next;
    });
    setNavIndex(null);
  };

  // dir=-1 (↑) walks OLDER, dir=1 (↓) walks NEWER. Storage is
  // newest-first, so older = higher index: ↑ first press lands on
  // history[0] (the most recent prompt), then index+1 per press.
  // (Previously inverted: first ↑ returned the OLDEST entry.)
  const recall = (dir: -1 | 1, current: string): string | null => {
    if (!history.length) return null;
    if (navIndex === null) {
      if (dir > 0) return null;
      draftRef.current = current;
      setNavIndex(0);
      return history[0];
    }
    const idx = navIndex - dir;
    if (idx >= history.length) return null;
    if (idx < 0) {
      setNavIndex(null);
      return draftRef.current;
    }
    setNavIndex(idx);
    return history[idx];
  };

  /** Call on every edit while navigating: the edited text becomes
   *  the draft ↓ falls back to, instead of being silently overwritten. */
  const noteEdit = (current: string) => {
    if (navIndex !== null) draftRef.current = current;
  };

  return { push, recall, navIndex, noteEdit };
}
