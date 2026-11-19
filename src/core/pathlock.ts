/**
 * P3 — Path-locked mutation queue.
 *
 * A lightweight read/write lock queue keyed by NORMALIZED absolute paths, with
 * directory-scope overlap. Read tools take a SHARED lock, write tools take an
 * EXCLUSIVE lock. Two locks conflict when either is a write AND their paths
 * overlap (equal, or one is an ancestor directory of the other).
 *
 * A module-level singleton means the queue persists across batches, turns and
 * parallel chunks — so concurrent writes to the same file (or to files in the
 * same directory the model is also globbing/grepping) are serialized instead
 * of racing over read-dirty-data / last-write-wins.
 */

type LockReq = {
  type: "read" | "write";
  path: string; // normalized absolute path
  isDir: boolean;
  resolve: () => void;
  /** Set when the waiter was abandoned (aborted) before the lock was granted. */
  cancelled?: boolean;
};

/** Normalize for lock identity: strip trailing separators and, on Windows
 * (case-insensitive FS), fold case so `c:\a\b.ts` and `C:\A\B.TS` are one lock. */
function norm(p: string): string {
  const s = p.replace(/[\\/]+$/, "");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

const SEP = /[\\/]/;

/** True when the two scoped PATH LOCKS overlap (must not run concurrently if one is a write). */
function overlap(
  a: { path: string; isDir: boolean },
  b: { path: string; isDir: boolean },
): boolean {
  const pa = norm(a.path);
  const pb = norm(b.path);
  if (pa === pb) return true;
  // A directory-scoped lock extends to its descendants.
  const dirHas = (dir: string, p: string) => {
    const d = norm(dir);
    return p.startsWith(d + "\\") || p.startsWith(d + "/");
  };
  if (a.isDir && dirHas(a.path, pb)) return true;
  if (b.isDir && dirHas(b.path, pa)) return true;
  return false;
}

function makeLock() {
  let queue: LockReq[] = [];
  let active: LockReq[] = [];

  function canGrant(req: LockReq): boolean {
    if (req.type === "write") {
      // exclusive: no overlapping lock of either type may be active
      return active.every((a) => !overlap(a, req));
    }
    // shared read: allowed unless an ACTIVE WRITE overlaps
    return active.every((a) => a.type !== "write" || !overlap(a, req));
  }

  function grant(): void {
    // Drop abandoned waiters before handing out anything: an aborted request
    // that is still queued would otherwise be granted later and hold a lock
    // nobody is waiting for, stalling every subsequent write to that path.
    queue = queue.filter((r) => !r.cancelled);
    for (const req of [...queue]) {
      if (canGrant(req)) {
        queue = queue.filter((r) => r !== req);
        active.push(req);
        req.resolve();
      }
    }
  }

  function acquire(req: LockReq, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      req.resolve = resolve;
      queue.push(req);
      grant();
      // A queued waiter that is aborted (tool timeout / Ctrl+C) must leave the
      // queue, or `grant()` would later wake a request whose caller is gone.
      if (signal) {
        const onAbort = () => {
          if (active.includes(req)) return; // already granted; caller cleans up
          req.cancelled = true;
          queue = queue.filter((r) => r !== req);
          resolve();
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  async function withLock<T>(
    path: string,
    isDir: boolean,
    type: "read" | "write",
    fn: () => T | Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const req: LockReq = { type, path: norm(path), isDir, resolve: () => {} };
    await acquire(req, signal);
    // Aborted while waiting: run nothing, take no lock.
    if (req.cancelled) throw new Error("aborted while waiting for file lock");
    try {
      return await fn();
    } finally {
      active = active.filter((a) => a !== req);
      grant();
    }
  }

  return { withLock };
}

/** Shared, cross-call, module-level lock queue. */
const fileLock = makeLock();

/**
 * Run `fn` holding a path-scoped lock.
 *  - type "write": exclusive (no concurrent overlapping read OR write)
 *  - type "read":  shared (concurrent reads OK; blocked only by an active write)
 */
export function withFileLock<T>(
  path: string,
  isDir: boolean,
  type: "read" | "write",
  fn: () => T | Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return fileLock.withLock(path, isDir, type, fn, signal);
}

/** Is a field path pointing at a writer target overlapping a read scope? (unused helper, kept for tests) */
export { overlap };
