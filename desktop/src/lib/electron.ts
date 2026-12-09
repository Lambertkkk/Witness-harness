/** True when running inside the Electron shell (preload exposed `window.witness`). */
export const IS_ELECTRON =
  typeof window !== "undefined" &&
  "witness" in (window as unknown as Record<string, unknown>);
