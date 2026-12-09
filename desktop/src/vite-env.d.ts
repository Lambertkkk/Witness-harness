/// <reference types="vite/client" />

/** Preload bridge exposed by electron/preload.cjs via contextBridge. */
export interface WitnessBridge {
  send: (line: string) => void;
  onMessage: (cb: (line: string) => void) => () => void;
  onExit: (cb: (code: number) => void) => () => void;
  /** One line of server stderr (startup diagnostics) forwarded to the UI. */
  onServerStderr?: (cb: (line: string) => void) => () => void;
  /** Buffered startup stderr lines the server emitted before we subscribed. */
  getServerStderr?: () => Promise<string[]>;
  /** Tell the main process which theme is active so caption buttons match. */
  setTitleBarTheme?: (light: boolean, dockOpen?: boolean) => void;
  /** Local OS user (no login system; display name only). */
  userInfo: () => Promise<{ username: string } | null>;
  /** Real filesystem path for a File (Electron webUtils); may be absent on old preloads. */
  getPathForFile?: (file: File) => string;
  /** Native directory picker; absent outside Electron. */
  pickDirectory?: () => Promise<string | null>;
  /** Open a local file in its OS default application; resolves to "" on success. */
  openPath?: (target: string) => Promise<string>;
}

declare global {
  interface Window {
    witness?: WitnessBridge;
  }
}

declare module "*.css";
