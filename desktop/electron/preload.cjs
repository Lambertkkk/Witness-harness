const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("witness", {
  send: (line) => ipcRenderer.send("server:send", line),
  onMessage: (cb) => {
    const listener = (_event, line) => cb(line);
    ipcRenderer.on("server:message", listener);
    return () => ipcRenderer.removeListener("server:message", listener);
  },
  userInfo: () => ipcRenderer.invoke("app:user-info"),
  onExit: (cb) => {
    const listener = (_event, code) => cb(code);
    ipcRenderer.on("server:exit", listener);
    return () => ipcRenderer.removeListener("server:exit", listener);
  },
});
