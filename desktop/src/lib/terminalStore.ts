/**
 * Terminal output buffers OUTSIDE React state.
 *
 * PTY chunks arrive constantly; routing each (even batched) through
 * the central reducer re-rendered every state consumer in the app.
 * Buffers now live here keyed by terminal id, and TerminalPanel
 * subscribes per-terminal via useSyncExternalStore — a chunk only
 * re-renders the panel that displays it. The mirror still caps at
 * 2000 chunks; xterm keeps its own 5000-line scrollback.
 */
const MAX_CHUNKS = 2000;
const EMPTY: string[] = [];

const chunksById = new Map<string, string[]>();
/** Absolute index of chunksById[id][0] in the terminal's lifetime
 *  stream. The panel consumes by absolute index: after the sliding
 *  cap drops old chunks, a relative index froze forever at the cap
 *  (writtenRef == length, pending always empty). */
const droppedById = new Map<string, number>();
const listenersById = new Map<string, Set<() => void>>();

function notify(id: string): void {
  const set = listenersById.get(id);
  if (!set) return;
  for (const fn of [...set]) fn();
}

export function appendTerminalOutput(terminalId: string, data: string): void {
  if (!data) return;
  const prev = chunksById.get(terminalId) ?? EMPTY;
  const next = [...prev, data];
  if (next.length > MAX_CHUNKS) {
    const trimmed = next.length - MAX_CHUNKS;
    chunksById.set(terminalId, next.slice(trimmed));
    droppedById.set(terminalId, (droppedById.get(terminalId) ?? 0) + trimmed);
  } else {
    chunksById.set(terminalId, next);
  }
  notify(terminalId);
}

/** Absolute stream index of the first retained chunk for this terminal. */
export function getTerminalDropped(terminalId: string | null | undefined): number {
  if (!terminalId) return 0;
  return droppedById.get(terminalId) ?? 0;
}

/** Stable snapshot reference for useSyncExternalStore (EMPTY when unknown). */
export function getTerminalChunks(terminalId: string | null | undefined): string[] {
  if (!terminalId) return EMPTY;
  return chunksById.get(terminalId) ?? EMPTY;
}

export function subscribeTerminalChunks(
  terminalId: string,
  listener: () => void,
): () => void {
  let set = listenersById.get(terminalId);
  if (!set) {
    set = new Set();
    listenersById.set(terminalId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listenersById.delete(terminalId);
  };
}

/** Drop a closed terminal's buffer (exit event; ids are never reused). */
export function clearTerminalBuffer(terminalId: string): void {
  droppedById.delete(terminalId);
  if (!chunksById.delete(terminalId)) return;
  notify(terminalId);
}
