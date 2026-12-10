/// <reference types="vite/client" />

export interface BrowserViewState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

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
  /** Open an http(s) URL in the OS default browser. */
  openExternal?: (url: string) => Promise<void>;
  /** Reveal a local file in the OS file manager (session menu). */
  revealPath?: (target: string) => Promise<void>;
  /** Native file picker for voice settings (whisper-cli exe / ggml model). */
  pickFile?: (kind: "bin" | "model") => Promise<string | null>;
  /** Local dictation: WAV bytes → whisper.cpp transcript (main process). */
  voiceTranscribe?: (args: {
    data: ArrayBuffer;
    binPath?: string;
    modelPath?: string;
  }) => Promise<{ text: string }>;
  /** Download the default base whisper model into userData/models. */
  voiceDownloadModel?: () => Promise<{ path: string; size: number; exists?: boolean }>;
  /** Resolve/check whisper binary + model availability. */
  voiceStatus?: (args: {
    binPath?: string;
    modelPath?: string;
  }) => Promise<{
    binPath: string;
    binFound: boolean;
    modelPath: string;
    modelFound: boolean;
    defaultModelPath: string;
  }>;
  onVoiceModelProgress?: (
    cb: (p: { received: number; total: number }) => void,
  ) => () => void;
  /** Embedded browser control op (navigate/snapshot/eval/screenshot/…). */
  browserControl?: (op: string, args?: Record<string, unknown>) => Promise<unknown>;
  /** Position the embedded browser view over the panel viewport. */
  browserSetBounds?: (
    bounds: { x: number; y: number; width: number; height: number },
    visible?: boolean,
  ) => void;
  browserState?: () => Promise<BrowserViewState>;
  onBrowserState?: (cb: (state: BrowserViewState) => void) => () => void;
}

declare global {
  interface Window {
    witness?: WitnessBridge;
  }
}

declare module "*.css";
