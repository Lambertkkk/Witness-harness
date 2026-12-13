/** Compact human durations: 0.4s / 2.3s / 1m 12s. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  // 59_950+ rounds to "60.0s" at 1dp — roll over to the minutes form.
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  let m = Math.floor(ms / 60_000);
  let s = Math.round((ms % 60_000) / 1000);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return s ? `${m}m ${s}s` : `${m}m`;
}

/** Relative time for session lists: 刚刚 / 5分钟前 / 2小时前 / 3天前 / 1月15日. */
export function formatRelative(time: number, now: number): string {
  const diff = Math.max(0, now - time);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)}天前`;
  const d = new Date(time);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** Compact timestamp for message footers: 12/8 23:50. */
export function formatTimestamp(time: number): string {
  const d = new Date(time);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

/** Elapsed clock for the running indicator: 0:03 / 1:24. */
export function formatElapsed(from: number, now: number): string {
  const s = Math.max(0, Math.floor((now - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function formatBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Rough token estimate for the composer hint (≈4 chars/token for CJK-latin mix). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.2);
}

/**
 * Stable React keys for a todo list. The wire protocol carries no
 * todo id, so key by content plus an occurrence ordinal among
 * identical contents: reordering or status flips keep each row's
 * identity, unlike a bare array index. (Two identical-content todos
 * with different statuses can still swap identity on reorder —
 * indistinguishable without server ids.)
 */
export function todoKeys(todos: ReadonlyArray<{ content: string }>): string[] {
  const seen = new Map<string, number>();
  return todos.map((t) => {
    const occ = seen.get(t.content) ?? 0;
    seen.set(t.content, occ + 1);
    return `${t.content}::${occ}`;
  });
}

/** Works with both Windows and POSIX separators. */
export function basename(p: string): string {
  if (!p) return "";
  return p.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
}
