/**
 * Idle-timeout wrapper for async streams.
 *
 * A stalled SSE connection (`for await` never yields and never throws) freezes
 * the whole TUI. We race each `next()` against a resettable timer; if no chunk
 * arrives within `idleMs`, we abort the request and throw a typed error so the
 * loop can classify it as a NETWORK/HANG failure instead of hanging forever.
 */
export class StreamIdleTimeoutError extends Error {
  constructor(public readonly idleMs: number) {
    super(`模型流空闲超时（${Math.round(idleMs / 1000)}s 未收到任何数据）`);
    this.name = "StreamIdleTimeoutError";
  }
}

export async function* withIdleTimeout<T>(
  source: AsyncIterable<T>,
  idleMs: number,
  onIdle?: () => void,
): AsyncGenerator<T, void, void> {
  const iterator = source[Symbol.asyncIterator]();
  while (true) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const idle = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onIdle?.();
        reject(new StreamIdleTimeoutError(idleMs));
      }, idleMs);
    });

    let next: IteratorResult<T>;
    try {
      // Each chunk resets the timer because a fresh `idle` is created per
      // iteration. Network stalls between chunks are what we catch.
      next = await Promise.race([iterator.next(), idle]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (next.done) return;
    yield next.value;
  }
}
