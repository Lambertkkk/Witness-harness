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
  /** Real filesystem path for a dropped/picked File (File.path is deprecated). */
  getPathForFile: (file) => webUtils.getPathForFile(file),
  getServerStderr: () => ipcRenderer.invoke("app:server-stderr"),
  setTitleBarTheme: (light, dockOpen) =>
    ipcRenderer.send("app:titlebar-theme", light, dockOpen),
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
