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
  /** Self-drawn window caption controls (frameless window). */
  windowControls?: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<boolean>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
  };
  /** Local OS user (no login system; display name only). */
  userInfo: () => Promise<{ username: string } | null>;
  /** Real filesystem path for a File (Electron webUtils); may be absent on old preloads. */
  getPathForFile?: (file: File) => string;
  /** Write clipboard-paste bytes to a real file in userData/attachments; resolves to its absolute path. */
  saveAttachmentFile?: (name: string, data: ArrayBuffer) => Promise<string>;
  /** Write text to the OS clipboard via main process; resolves true on success. */
  clipboardWrite?: (text: string) => Promise<boolean>;
  /** Encrypt a secret for at-rest storage; resolves "enc:v1:…" or null when unavailable. */
  encryptSecret?: (text: string) => Promise<string | null>;
  /** Synchronous decrypt for the adapter's sync send path; null on failure. */
  decryptSecretSync?: (blob: string) => string | null;
  /** Region screenshot overlay events + actions (screenshot.html). */
  onScreenshotShow?: (
    cb: (payload: {
      dataUrl: string;
      width: number;
      height: number;
      seq?: number;
      reset?: boolean;
    }) => void,
  ) => () => void;
  screenshotCopy?: (dataUrl: string) => Promise<boolean>;
  screenshotSave?: (dataUrl: string) => Promise<boolean>;
  screenshotPin?: (dataUrl: string, w: number, h: number) => Promise<boolean>;
  screenshotClose?: () => Promise<boolean>;
  screenshotReady?: () => Promise<{
    seq: number;
    dataUrl: string;
    width: number;
    height: number;
  } | null>;
  /** Register/unregister the screenshot hotkey; resolves the accelerator that took effect, or false. */
  setScreenshotHotkey?: (on: boolean) => Promise<string | false>;
  /** Open/close the region screenshot overlay (composer camera button). */
  screenshotToggle?: () => Promise<boolean>;
  /** Native directory picker; absent outside Electron. */
  pickDirectory?: () => Promise<string | null>;
  /** Open a local file in its OS default application; resolves to "" on success. */
  openPath?: (target: string) => Promise<string>;
  /** Open an http(s) URL in the OS default browser. */
  openExternal?: (url: string) => Promise<void>;
  /** Reveal a local file in the OS file manager (session menu). */
  revealPath?: (target: string) => Promise<void>;
  /** Native file picker (generic). */
  pickFile?: (kind: "bin" | "model") => Promise<string | null>;
  /** Local dictation: WAV bytes → SenseVoice transcript (main-process worker). */
  voiceTranscribe?: (args: {
    data: ArrayBuffer;
    language?: string;
  }) => Promise<{ text: string }>;
  /** Streaming dictation: start a worker session, push PCM16 chunks, stop for final text. */
  voiceStreamStart?: (args?: { language?: string }) => Promise<boolean>;
  voiceStreamChunk?: (samples: ArrayBuffer) => void;
  voiceStreamStop?: () => Promise<{ text: string }>;
  voiceStreamCancel?: () => void;
  onVoiceStreamUpdate?: (
    cb: (u: { committed: string; provisional: string }) => void,
  ) => () => void;
  /** Download the SenseVoice INT8 model set into userData/models. */
  voiceDownloadModel?: () => Promise<{ modelPath: string; exists?: boolean }>;
  /** Cancel an in-flight model download. */
  voiceDownloadCancel?: () => Promise<boolean>;
  /** SenseVoice engine/model availability. */
  voiceStatus?: () => Promise<{
    engine: string;
    modelReady: boolean;
    modelPath: string;
    tokensPath: string;
    vadPath: string;
    engineRunning: boolean;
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
  /** Workspace roots allowed for file: navigation in the embedded browser. */
  browserSetFileRoots?: (roots: string[]) => void;
  /** Mirror the close-to-tray preference into main. */
  setCloseToTray?: (enabled: boolean) => void;
  /** Fully quit the app (also stops the server subprocess). */
  quitApp?: () => Promise<boolean>;
  browserState?: () => Promise<BrowserViewState>;
  onBrowserState?: (cb: (state: BrowserViewState) => void) => () => void;
}

declare global {
  interface Window {
    witness?: WitnessBridge;
  }
}

declare module "*.css";
