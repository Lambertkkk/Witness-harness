/** Local dev-server preview helpers (shared by the Preview panel). */

/** Common dev-server ports, probed in order when no manual URL is set. */
export const PROBE_PORTS = [5173, 5174, 3000, 4173, 3001, 8080, 5175, 4000, 5000, 8000];

export const PREVIEW_URL_KEY = "witness:preview-url";

/**
 * Normalize user-entered preview text to a loadable URL:
 * - a bare port number ("3000") → http://127.0.0.1:3000/
 * - host or host:port without scheme → http:// prefix
 * - empty/invalid → undefined
 */
export function normalizePreviewUrl(input: string): string | undefined {
  const raw = input.trim();
  if (!raw) return undefined;
  // A bare port number means localhost — without this, the URL parser
  // reads "3000" as an integer IPv4 host (http://0.0.11.184/).
  if (/^\d{1,5}$/.test(raw)) {
    const port = Number(raw);
    return port >= 1 && port <= 65535 ? `http://127.0.0.1:${port}/` : undefined;
  }
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname) return undefined;
    if (!url.pathname || url.pathname === "") url.pathname = "/";
    return url.toString();
  } catch {
    return undefined;
  }
}

export function readStoredPreviewUrl(): string | undefined {
  try {
    return normalizePreviewUrl(localStorage.getItem(PREVIEW_URL_KEY) ?? "");
  } catch {
    return undefined;
  }
}

export function storePreviewUrl(url: string | undefined): void {
  try {
    if (url) localStorage.setItem(PREVIEW_URL_KEY, url);
    else localStorage.removeItem(PREVIEW_URL_KEY);
  } catch {
    /* storage unavailable (private mode) — preview still works session-locally */
  }
}
