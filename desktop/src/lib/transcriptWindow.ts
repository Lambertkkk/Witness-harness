/**
 * Bounded rendering window for the transcript.
 *
 * A resumed session can hold hundreds of nodes; mounting (and
 * markdown-parsing) all of them in the switch commit froze the
 * window. The conversation therefore mounts only the most recent
 * TRANSCRIPT_WINDOW nodes and expands upward in chunks. The window
 * is anchored by node key (not index) so prepends/appends never
 * shift the reading position, and `null` anchor means "tail mode":
 * the last window, following the live bottom.
 */
export const TRANSCRIPT_WINDOW = 80;

export interface KeyedNode {
  key: string;
}

/** First rendered index for `anchorKey` (null/gone anchor = tail window). */
export function windowStartIndex(
  nodes: readonly KeyedNode[],
  anchorKey: string | null,
  size = TRANSCRIPT_WINDOW,
): number {
  if (nodes.length <= size) return 0;
  if (anchorKey == null) return nodes.length - size;
  const idx = nodes.findIndex((n) => n.key === anchorKey);
  return idx < 0 ? nodes.length - size : idx;
}

/**
 * Anchor one window further up. Returns the unchanged anchor when
 * everything held is already rendered (caller should fetch the
 * next server page instead).
 */
export function expandedAnchorKey(
  nodes: readonly KeyedNode[],
  anchorKey: string | null,
  size = TRANSCRIPT_WINDOW,
): string | null {
  const start = windowStartIndex(nodes, anchorKey, size);
  if (start <= 0) return anchorKey;
  return nodes[Math.max(0, start - size)]?.key ?? anchorKey;
}

/** True when arriving in one commit is a replay/batch, not live streaming. */
export function isBatchArrival(prevCount: number, nextCount: number, threshold = 8): boolean {
  return nextCount - prevCount > threshold;
}
