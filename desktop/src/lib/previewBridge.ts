/** Window-event bridge: ask the shell to open a file in the Preview tab. */
export const OPEN_PREVIEW_EVENT = "witness:open-preview";

export function openPreview(path: string): void {
  window.dispatchEvent(
    new CustomEvent<string>(OPEN_PREVIEW_EVENT, { detail: path }),
  );
}
