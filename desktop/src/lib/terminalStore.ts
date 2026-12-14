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
/** Byte cap in addition to the chunk cap: 2000 huge chunks (e.g. a
 *  `cat` of a big file) could otherwise pin tens of MB per terminal. */
const MAX_BYTES = 2 * 1024 * 1024;
const EMPTY: string[] = [];

export interface TerminalSnapshot {
  chunks: string[];
  /** Absolute stream index of chunks[0] (see droppedById). Bundled
   *  with the chunks in ONE snapshot object so a consumer can never
   *  read a torn (chunks, dropped) pair across an append. */
  dropped: number;
}
const EMPTY_SNAPSHOT: TerminalSnapshot = { chunks: EMPTY, dropped: 0 };

const chunksById = new Map<string, string[]>();
/** Absolute index of chunksById[id][0] in the terminal's lifetime
 *  stream. The panel consumes by absolute index: after the sliding
 *  cap drops old chunks, a relative index froze forever at the cap
 *  (writtenRef == length, pending always empty). */
const droppedById = new Map<string, number>();
const listenersById = new Map<string, Set<() => void>>();
/** Immutable snapshots for useSyncExternalStore, rebuilt lazily on
 *  read after a version bump. Appends mutate the internal array in
 *  place (O(1) amortized) — previously every append copied up to
 *  2000 entries even when nobody was subscribed yet. */
const versionById = new Map<string, number>();
const snapshotById = new Map<string, { version: number; snap: TerminalSnapshot }>();
const bytesById = new Map<string, number>();

function notify(id: string): void {
  const set = listenersById.get(id);
  if (!set) return;
  for (const fn of [...set]) fn();
}

export function appendTerminalOutput(terminalId: string, data: string): void {
  if (!data) return;
  let buf = chunksById.get(terminalId);
  if (!buf) {
    buf = [];
    chunksById.set(terminalId, buf);
  }
  buf.push(data);
  let bytes = (bytesById.get(terminalId) ?? 0) + data.length;
  if (buf.length > MAX_CHUNKS || bytes > MAX_BYTES) {
    let trimmed = 0;
    while (buf.length - trimmed > MAX_CHUNKS || bytes > MAX_BYTES) {
      const head = buf[trimmed]!;
      trimmed++;
      bytes -= head.length;
      // Never drop the chunk just appended (single chunk larger
      // than the byte cap stays whole; the next append re-trims).
      if (trimmed >= buf.length) break;
    }
    buf.splice(0, trimmed);
    droppedById.set(terminalId, (droppedById.get(terminalId) ?? 0) + trimmed);
  }
  bytesById.set(terminalId, bytes);
  versionById.set(terminalId, (versionById.get(terminalId) ?? 0) + 1);
  notify(terminalId);
}

/** Atomic (chunks, dropped) snapshot for useSyncExternalStore.
 *  Rebuilt only when the buffer changed since the last read. */
export function getTerminalSnapshot(
  terminalId: string | null | undefined,
): TerminalSnapshot {
  if (!terminalId) return EMPTY_SNAPSHOT;
  const buf = chunksById.get(terminalId);
  if (!buf) return EMPTY_SNAPSHOT;
  const version = versionById.get(terminalId) ?? 0;
  const cached = snapshotById.get(terminalId);
  if (cached && cached.version === version) return cached.snap;
  const snap: TerminalSnapshot = {
    chunks: [...buf],
    dropped: droppedById.get(terminalId) ?? 0,
  };
  snapshotById.set(terminalId, { version, snap });
  return snap;
}

/** Absolute stream index of the first retained chunk for this terminal. */
export function getTerminalDropped(terminalId: string | null | undefined): number {
  return getTerminalSnapshot(terminalId).dropped;
}

/** Stable snapshot reference for useSyncExternalStore (EMPTY when unknown). */
export function getTerminalChunks(terminalId: string | null | undefined): string[] {
  return getTerminalSnapshot(terminalId).chunks;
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
  bytesById.delete(terminalId);
  droppedById.delete(terminalId);
  versionById.delete(terminalId);
  snapshotById.delete(terminalId);
  if (!chunksById.delete(terminalId)) return;
  notify(terminalId);
}
