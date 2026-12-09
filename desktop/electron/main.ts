import { app, BrowserWindow, ipcMain, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

let win: BrowserWindow | null = null;
let server: ChildProcess | null = null;
let serverLineBuf = "";

/** Resolve the harness server executable. Override with WITNESS_SERVER_CMD. */
function serverCommand(): { cmd: string; args: string[] } {
  const override = process.env.WITNESS_SERVER_CMD;
  if (override) {
    const parts = override.split(/\s+/);
    return { cmd: parts[0]!, args: parts.slice(1) };
  }
  // Default: sibling llm-harness checkout, run its server entry via tsx.
  const harnessDir = path.resolve(__dirname, "..", "..", "llm-harness");
  return {
    cmd: process.execPath,
    args: [
      path.join(harnessDir, "node_modules", "tsx", "dist", "cli.mjs"),
      path.join(harnessDir, "src", "server", "cli.ts"),
    ],
  };
}

function startHarnessServer(): void {
  if (server && !server.killed) return;
  const { cmd, args } = serverCommand();
  const harnessDir = path.resolve(__dirname, "..", "..", "llm-harness");
  server = spawn(cmd, args, {
    cwd: harnessDir,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // process.execPath is electron.exe; make it behave as plain Node for tsx.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  server.stderr?.on("data", (d: Buffer) => {
    process.stderr.write(`[witness-server] ${d.toString("utf8")}`);
  });
  server.stdout?.on("data", (d: Buffer) => {
    serverLineBuf += d.toString("utf8");
    let nl: number;
    while ((nl = serverLineBuf.indexOf("\n")) >= 0) {
      const line = serverLineBuf.slice(0, nl).trim();
      serverLineBuf = serverLineBuf.slice(nl + 1);
      if (!line || !win) continue;
      win.webContents.send("server:message", line);
    }
  });
  server.on("exit", (code) => {
    server = null;
    win?.webContents.send("server:exit", code);
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const isDev = process.env.NODE_ENV !== "production" && !app.isPackaged;
  if (isDev) {
    void win.loadURL("http://127.0.0.1:5173");
  } else {
    void win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
}

app.whenReady().then(() => {
  createWindow();
  startHarnessServer();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

ipcMain.on("server:send", (_event, line: string) => {
  if (!server?.stdin || server.killed) return;
  server.stdin.write(line.endsWith("\n") ? line : line + "\n");
});

app.on("window-all-closed", () => {
  if (server && !server.killed) server.kill();
  if (process.platform !== "darwin") app.quit();
});
