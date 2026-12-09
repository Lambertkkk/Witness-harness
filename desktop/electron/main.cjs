/* Electron main process (CommonJS entry). Mirrors electron/main.ts. */
const { app, BrowserWindow, ipcMain, shell, Menu } = require("electron");
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let win = null;
let server = null;
let serverLineBuf = "";

/**
 * Write to a stdio stream without ever throwing. When Electron is launched from
 * a shell whose pipe closed (or a packaged app with no console), writing to
 * stderr raises EPIPE and would otherwise crash the main process.
 */
function safeWrite(stream, text) {
  try {
    if (!stream || stream.destroyed || !stream.writable) return;
    stream.write(text);
  } catch {
    /* ignore: losing a log line must never take down the app */
  }
}

function serverCommand() {
  const override = process.env.WITNESS_SERVER_CMD;
  if (override) {
    const parts = override.split(/\s+/);
    return { cmd: parts[0], args: parts.slice(1), cwd: undefined };
  }
  // Two supported layouts: desktop as a sibling of llm-harness
  // (../llm-harness) or vendored inside the repo as desktop/ (repo root).
  const candidates = [
    path.resolve(__dirname, "..", "..", "llm-harness"),
    path.resolve(__dirname, "..", ".."),
  ];
  const harnessDir =
    candidates.find((c) => existsSync(path.join(c, "src", "server", "cli.ts"))) ??
    candidates[0];
  return {
    cmd: process.execPath,
    args: [
      path.join(harnessDir, "node_modules", "tsx", "dist", "cli.mjs"),
      path.join(harnessDir, "src", "server", "cli.ts"),
    ],
    cwd: harnessDir,
  };
}

function startHarnessServer() {
  // Idempotent: one server per app. Anything else would leak a tsx process and
  // a whole PTY tree on every adapter switch.
  if (server && !server.killed) return;
  if (server) {
    // A dead-but-not-reaped reference: drop it before spawning the next one.
    server = null;
  }
  const { cmd, args, cwd } = serverCommand();
  server = spawn(cmd, args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // process.execPath is electron.exe; make it behave as plain Node for tsx.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  if (server.stderr)
    server.stderr.on("data", (d) => safeWrite(process.stderr, `[witness-server] ${d}`));
  if (server.stdout)
    server.stdout.on("data", (d) => {
      serverLineBuf += d.toString("utf8");
      let nl;
      while ((nl = serverLineBuf.indexOf("\n")) >= 0) {
        const line = serverLineBuf.slice(0, nl).trim();
        serverLineBuf = serverLineBuf.slice(nl + 1);
        if (!line || !win) continue;
        win.webContents.send("server:message", line);
      }
    });
  const child = server;
  child.on("exit", (code) => {
    // Only clear the slot if it still points at THIS child: a quick restart
    // could have replaced it, and clobbering that reference leaks a process.
    if (server === child) server = null;
    if (win) win.webContents.send("server:exit", code);
  });
}

/** Kill the server child and everything it spawned (PTY shells included). */
function stopHarnessServer() {
  const child = server;
  server = null;
  if (!child || child.killed) return;
  try {
    child.stdin?.end();
  } catch {
    /* already closed */
  }
  try {
    child.kill();
  } catch {
    /* already gone */
  }
  // Belt and braces on Windows: a PTY shell outlives a parent that only got
  // SIGTERM, so forcibly drop the whole tree.
  if (process.platform === "win32" && child.pid) {
    const { spawnSync } = require("node:child_process");
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
      });
    } catch {
      /* taskkill unavailable */
    }
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    // Self-drawn titlebar: hide the OS frame chrome but keep resize + shadow.
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 12, y: 12 },
    // Windows caption buttons (min/max/close) drawn over the web content.
    // Height matches the renderer's 44px column-head row; the renderer
    // reserves the same width at the top-right in Electron (see TopBar).
    ...(process.platform === "win32"
      ? { titleBarOverlay: { color: "#202020", symbolColor: "#ffffff", height: 44 } }
      : {}),
    // No native File/Edit/View menu: the app has its own 38px titlebar and
    // stacking both would show two chrome rows (v2 §1).
    autoHideMenuBar: true,
    backgroundColor: "#050505",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  const isDev = process.env.NODE_ENV !== "production" && !app.isPackaged;
  if (isDev) win.loadURL("http://127.0.0.1:5173");
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  // Surface renderer failures instead of showing a silent blank window.
  win.webContents.on("render-process-gone", (_e, details) =>
    safeWrite(process.stderr, `[renderer gone] ${JSON.stringify(details)}\n`),
  );
  win.webContents.on("did-fail-load", (_e, code, desc, url) =>
    safeWrite(process.stderr, `[load failed] ${code} ${desc} ${url}\n`),
  );
  win.webContents.on("console-message", (_e, level, message, line, source) => {
    safeWrite(process.stderr, `[renderer:${level}] ${source}:${line} ${message}\n`);
  });
}

app.whenReady().then(() => {
  // Remove the default application menu entirely so only our titlebar shows.
  Menu.setApplicationMenu(null);
  createWindow();
  startHarnessServer();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// A closed stdout/stderr pipe must not crash the app (Windows shells do this).
process.on("EPIPE", () => {});
process.stdout?.on?.("error", () => {});
process.stderr?.on?.("error", () => {});

/** Local (no-login) user info for the sidebar identity row. */
ipcMain.handle("app:user-info", () => {
  try {
    return { username: os.userInfo().username };
  } catch {
    return null;
  }
});

ipcMain.on("server:send", (_event, line) => {
  if (!server || !server.stdin || server.killed || server.stdin.destroyed) return;
  try {
    server.stdin.write(line.endsWith("\n") ? line : line + "\n");
  } catch {
    /* server went away mid-write */
  }
});

app.on("window-all-closed", () => {
  stopHarnessServer();
  if (process.platform !== "darwin") app.quit();
});

// Never leave an orphaned server (or its PTY children) behind when the app
// quits, reloads, or crashes.
app.on("before-quit", stopHarnessServer);
app.on("will-quit", stopHarnessServer);
process.on("exit", stopHarnessServer);
