/**
 * Ask the conversation surface to jump to the latest message.
 *
 * Sending from the composer goes through the adapter directly (no
 * shared callback into Conversation), so — like the preview bridge —
 * this rides a window event. Conversation listens and calls its
 * useAutoScroll scrollToBottom, which also re-pins streaming follow.
 */
export const SCROLL_TO_BOTTOM_EVENT = "witness:scroll-to-bottom";

export function requestScrollToBottom(): void {
  window.dispatchEvent(new CustomEvent(SCROLL_TO_BOTTOM_EVENT));
}
