/**
 * Minimal bridge for the region-screenshot overlay ONLY.
 *
 * The overlay page previously loaded the full main-window preload
 * (server:send, browser:control with eval, file pickers, …), so any
 * XSS in that page inherited the app's entire IPC surface. This
 * preload exposes exactly the five screenshot actions the page uses.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("witness", {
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
});
