/// <reference types="vite/client" />

/** Preload bridge exposed by electron/preload.cjs via contextBridge. */
export interface WitnessBridge {
  send: (line: string) => void;
  onMessage: (cb: (line: string) => void) => () => void;
  onExit: (cb: (code: number) => void) => () => void;
  /** Local OS user (no login system; display name only). */
  userInfo: () => Promise<{ username: string } | null>;
}

declare global {
  interface Window {
    witness?: WitnessBridge;
  }
}

declare module "*.css";
