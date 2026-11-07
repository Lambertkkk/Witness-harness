/**
 * Ctrl+C policy (ADR 0006 / D22), extracted as a pure function so it can be
 * unit tested without a PTY.
 *
 * Rules:
 *  - a running controller is aborted (session preserved); the interrupt is timed
 *  - a second interrupt within DOUBLE_TAP_MS while idle exits
 *  - a single interrupt while idle is a no-op with a hint
 */
export const DOUBLE_TAP_MS = 2000;

export type InterruptDecision =
  | { action: 'abort' }
  | { action: 'exit' }
  | { action: 'hint' };

export function decideInterrupt(opts: {
  running: boolean;
  now: number;
  lastInterruptAt: number;
  doubleTapMs?: number;
}): { decision: InterruptDecision; lastInterruptAt: number } {
  const gap = opts.now - opts.lastInterruptAt;
  const window = opts.doubleTapMs ?? DOUBLE_TAP_MS;

  if (opts.running) {
    return { decision: { action: 'abort' }, lastInterruptAt: opts.now };
  }
  if (gap < window) {
    return { decision: { action: 'exit' }, lastInterruptAt: opts.now };
  }
  return { decision: { action: 'hint' }, lastInterruptAt: opts.now };
}
