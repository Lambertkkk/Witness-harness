const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("witness", {
  send: (line) => ipcRenderer.send("server:send", line),
  onMessage: (cb) => {
    const listener = (_event, line) => cb(line);
    ipcRenderer.on("server:message", listener);
    return () => ipcRenderer.removeListener("server:message", listener);
  },
  userInfo: () => ipcRenderer.invoke("app:user-info"),
  pickDirectory: () => ipcRenderer.invoke("app:pick-directory"),
  openPath: (target) => ipcRenderer.invoke("app:open-path", target),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  revealPath: (target) => ipcRenderer.invoke("app:reveal", target),
  pickFile: (kind) => ipcRenderer.invoke("app:pick-file", kind),
  /** Local dictation (whisper.cpp in main). */
  voiceTranscribe: (args) => ipcRenderer.invoke("voice:transcribe", args),
  voiceStreamStart: (args) => ipcRenderer.invoke("voice:stream-start", args ?? {}),
  voiceStreamChunk: (samples) => ipcRenderer.send("voice:stream-chunk", samples),
  voiceStreamStop: () => ipcRenderer.invoke("voice:stream-stop"),
  voiceStreamCancel: () => ipcRenderer.send("voice:stream-cancel"),
  onVoiceStreamUpdate: (cb) => {
    const listener = (_event, u) => cb(u);
    ipcRenderer.on("voice:stream-update", listener);
    return () => ipcRenderer.removeListener("voice:stream-update", listener);
  },
  voiceDownloadModel: () => ipcRenderer.invoke("voice:download-model"),
  voiceDownloadCancel: () => ipcRenderer.invoke("voice:download-cancel"),
  voiceStatus: () => ipcRenderer.invoke("voice:status"),
  onVoiceModelProgress: (cb) => {
    const listener = (_event, p) => cb(p);
    ipcRenderer.on("voice:model-progress", listener);
    return () => ipcRenderer.removeListener("voice:model-progress", listener);
  },
  /** Embedded browser: control ops shared by the panel toolbar and model tools. */
  browserControl: (op, args) => ipcRenderer.invoke("browser:control", op, args ?? {}),
  browserSetBounds: (bounds, visible) => ipcRenderer.send("browser:set-bounds", bounds, visible),
  /** Close-to-tray preference mirrored from renderer state. */
  setCloseToTray: (enabled) => ipcRenderer.send("app:set-close-to-tray", !!enabled),
  /** Fully quit the app (tray/Settings exit). */
  quitApp: () => ipcRenderer.invoke("app:quit"),
  /** Workspace roots the embedded browser may open via file: URLs (main-process fence). */
  browserSetFileRoots: (roots) => ipcRenderer.send("browser:set-file-roots", roots ?? []),
  browserState: () => ipcRenderer.invoke("browser:state"),
  onBrowserState: (cb) => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on("browser:state", listener);
    return () => ipcRenderer.removeListener("browser:state", listener);
  },
  /** Real filesystem path for a dropped/picked File (File.path is deprecated). */
  getPathForFile: (file) => webUtils.getPathForFile(file),
  /** Materialize in-memory bytes (clipboard paste) as a real file; resolves to its absolute path. */
  saveAttachmentFile: (name, data) => ipcRenderer.invoke("attachments:save-file", name, data),
  /** Write text to the OS clipboard via main (renderer clipboard API is unreliable here). */
  clipboardWrite: (text) => ipcRenderer.invoke("clipboard:write", text),
  /** API-key encryption at rest (main-process safeStorage). */
  encryptSecret: (text) => ipcRenderer.invoke("secrets:encrypt", text),
  decryptSecretSync: (blob) => ipcRenderer.sendSync("secrets:decrypt-sync", blob),
  /** Region screenshot overlay: push payloads + actions. */
  onScreenshotShow: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on("screenshot:show", listener);
    return () => ipcRenderer.removeListener("screenshot:show", listener);
  },
  screenshotCopy: (dataUrl) => ipcRenderer.invoke("screenshot:copy", dataUrl),
  screenshotSave: (dataUrl) => ipcRenderer.invoke("screenshot:save", dataUrl),
  screenshotPin: (dataUrl, w, h) => ipcRenderer.invoke("screenshot:pin", dataUrl, w, h),
  screenshotClose: () => ipcRenderer.invoke("screenshot:close"),
  screenshotReady: () => ipcRenderer.invoke("screenshot:ready"),
  setScreenshotHotkey: (on) => ipcRenderer.invoke("screenshot:set-hotkey", on),
  screenshotToggle: () => ipcRenderer.invoke("screenshot:toggle"),
  getServerStderr: () => ipcRenderer.invoke("app:server-stderr"),
  windowControls: {
    minimize: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
    close: () => ipcRenderer.invoke("window:close"),
    isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
    onMaximizeChange: (cb) => {
      const listener = (_event, state) => cb(state);
      ipcRenderer.on("window:maximize-changed", listener);
      return () => ipcRenderer.removeListener("window:maximize-changed", listener);
    },
  },
  onServerStderr: (cb) => {
    const listener = (_event, line) => cb(line);
    ipcRenderer.on("server:stderr", listener);
    return () => ipcRenderer.removeListener("server:stderr", listener);
  },
  onExit: (cb) => {
    const listener = (_event, code) => cb(code);
    ipcRenderer.on("server:exit", listener);
    return () => ipcRenderer.removeListener("server:exit", listener);
  },
});
