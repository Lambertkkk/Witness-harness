/* Electron main process (CommonJS entry). Mirrors electron/main.ts. */
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require("electron");
const { spawn } = require("node:child_process");
const { existsSync, mkdirSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let win = null;
let server = null;
let serverLineBuf = "";
// Ring buffer of recent server stderr lines. The server is spawned before
// the renderer subscribes, so early crash lines would be lost without this;
// the renderer pulls them at startup via app:server-stderr.
let serverStderrBuffer = [];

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

/**
 * Send to the renderer only while the window + webContents are alive.
 * Server child callbacks (stdout/exit/stderr) fire during shutdown —
 * after the window is destroyed — and a bare `win` truthiness check
 * still throws "Object has been destroyed" from webContents.send.
 */
function sendToRenderer(channel, payload) {
  try {
    if (!win || win.isDestroyed()) return;
    const contents = win.webContents;
    if (!contents || contents.isDestroyed()) return;
    contents.send(channel, payload);
  } catch {
    /* window went away mid-send; the next spawn reconnects the renderer */
  }
}

function serverCommand() {
  // Packaged build: the harness server ships as an extraResource
  // (electron-builder.yml → <resources>/server, staged by
  // scripts/stage-server.mjs). Run its built entry with this same Electron
  // binary in Node mode (ELECTRON_RUN_AS_NODE is set at spawn time).
  if (app.isPackaged) {
    const serverDir = path.join(process.resourcesPath, "server");
    // History must survive reinstalls: the server's default sessions dir is
    // <cwd>/.harness/sessions, and the resources dir is replaced on upgrade.
    // Pin packaged sessions to the per-user appData dir (stable across
    // installs); both env overrides are honored when the user sets them, so
    // pointing HARNESS_SESSIONS_DIR at a dev checkout's .harness/sessions
    // makes packaged builds see that history too. The default workspace is
    // the home directory (the cwd picker can switch per session).
    // Default workspace: a dedicated empty dir under userData — NOT the home
    // directory (first-prompt symbol scans over $HOME are pathological).
    const workspaceDir = path.join(app.getPath("userData"), "workspace");
    try {
      mkdirSync(workspaceDir, { recursive: true });
    } catch {
      /* server will surface FS errors itself */
    }
    // Extra session stores to merge (dev/CLI history recognition): user-level
    // store always, plus a sibling llm-harness checkout's .harness/sessions
    // when this unpacked build sits next to one (dev smoke layout).
    const extraDirs = [path.join(os.homedir(), ".witness", "sessions")];
    const appDir = path.dirname(app.getAppPath());
    for (const up of ["../../..", "../../../.."]) {
      const candidate = path.resolve(
        appDir,
        up,
        "llm-harness",
        ".harness",
        "sessions",
      );
      if (existsSync(candidate)) extraDirs.push(candidate);
    }
    if (process.env.HARNESS_SESSIONS_DIR_EXTRA) {
      extraDirs.push(...process.env.HARNESS_SESSIONS_DIR_EXTRA.split(path.delimiter));
    }
    const env = {
      HARNESS_SESSIONS_DIR:
        process.env.HARNESS_SESSIONS_DIR ?? path.join(app.getPath("userData"), "sessions"),
      HARNESS_CWD: process.env.HARNESS_CWD ?? workspaceDir,
      HARNESS_WORKSPACE: process.env.HARNESS_WORKSPACE ?? workspaceDir,
      HARNESS_SESSIONS_DIR_EXTRA: [...new Set(extraDirs)].join(path.delimiter),
      // node-pty ships in external/ (electron-builder drops node_modules
      // from extraResources); NODE_PATH lets the server's bare
      // require("node-pty") resolve there as a fallback to its explicit
      // ../../external/node-pty relative load.
      NODE_PATH: [path.join(serverDir, "external"), process.env.NODE_PATH]
        .filter(Boolean)
        .join(path.delimiter),
    };
    return {
      cmd: process.execPath,
      args: [path.join(serverDir, "dist", "server", "cli.js")],
      cwd: serverDir,
      env,
    };
  }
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

// Bounded auto-restart: if the server dies (crash, bad build), respawn it a
// few times instead of leaving the renderer in "connecting" forever. The
// counter resets after the child survives 15s; quitting suppresses restarts.
let serverQuitting = false;
let serverRestartCount = 0;
let serverRestartTimer = null;
let serverAliveTimer = null;

function startHarnessServer() {
  // Idempotent: one server per app. Anything else would leak a tsx process and
  // a whole PTY tree on every adapter switch.
  if (server && !server.killed) return;
  if (server) {
    // A dead-but-not-reaped reference: drop it before spawning the next one.
    server = null;
  }
  const { cmd, args, cwd, env: serverEnv } = serverCommand();
  server = spawn(cmd, args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // process.execPath is electron.exe; make it behave as plain Node for tsx.
    env: { ...process.env, ...serverEnv, ELECTRON_RUN_AS_NODE: "1" },
  });
  const pushServerStderr = (line) => {
    const capped = String(line).trim().slice(0, 300);
    if (!capped) return;
    serverStderrBuffer = [...serverStderrBuffer.slice(-19), capped];
    sendToRenderer("server:stderr", capped);
  };
  if (server.stderr)
    server.stderr.on("data", (d) => {
      const text = d.toString("utf8");
      safeWrite(process.stderr, `[witness-server] ${text}`);
      // Forward to the renderer so a packaged server that fails to start
      // explains itself in the UI instead of an infinite "connecting".
      for (const line of text.split(/\r?\n/)) pushServerStderr(line);
    });
  server.on("error", (err) => {
    pushServerStderr(`spawn error: ${String(err && err.message ? err.message : err)}`);
  });
  pushServerStderr(`spawned server pid=${server.pid} args=${args.join(" ")}`);
  if (server.stdout)
    server.stdout.on("data", (d) => {
      serverLineBuf += d.toString("utf8");
      let nl;
      while ((nl = serverLineBuf.indexOf("\n")) >= 0) {
        const line = serverLineBuf.slice(0, nl).trim();
        serverLineBuf = serverLineBuf.slice(nl + 1);
        if (!line) continue;
        sendToRenderer("server:message", line);
      }
    });
  const child = server;
  if (serverAliveTimer) clearTimeout(serverAliveTimer);
  serverAliveTimer = setTimeout(() => {
    // Survived long enough to count as healthy: forgive past crashes.
    serverRestartCount = 0;
  }, 15000);
  if (serverAliveTimer.unref) serverAliveTimer.unref();
  child.on("exit", (code) => {
    // Only clear the slot if it still points at THIS child: a quick restart
    // could have replaced it, and clobbering that reference leaks a process.
    if (server === child) server = null;
    pushServerStderr(`server exited code=${code}`);
    sendToRenderer("server:exit", code);
    if (serverQuitting) return;
    serverRestartCount += 1;
    if (serverRestartCount > 5) {
      safeWrite(
        process.stderr,
        `[witness-server] gave up restarting after ${serverRestartCount} rapid exits (last code ${code})\n`,
      );
      return;
    }
    serverRestartTimer = setTimeout(startHarnessServer, 800);
    if (serverRestartTimer.unref) serverRestartTimer.unref();
  });
}

/** Kill the server child and everything it spawned (PTY shells included). */
function stopHarnessServer() {
  serverQuitting = true;
  if (serverRestartTimer) clearTimeout(serverRestartTimer);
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
      ? { titleBarOverlay: { color: "#e8e8e8", symbolColor: "#171717", height: 44 } }
      : {}),
    // No native File/Edit/View menu: the app has its own 38px titlebar and
    // stacking both would show two chrome rows (v2 §1).
    autoHideMenuBar: true,
    backgroundColor: "#efefef",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  const createdWindow = win;
  createdWindow.on("closed", () => {
    if (win === createdWindow) win = null;
  });
  const isDev = process.env.NODE_ENV !== "production" && !app.isPackaged;
  if (isDev) win.loadURL("http://127.0.0.1:5173");
  else
    win
      .loadFile(path.join(__dirname, "..", "dist", "index.html"))
      .catch((err) =>
        safeWrite(process.stderr, `[renderer failed to load] ${String(err)}\n`),
      );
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

/** Native directory picker for workspace switching (TopBar cwd). */
ipcMain.handle("app:pick-directory", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

/** Renderer theme → Windows caption-button overlay colors follow it. */
ipcMain.on("app:titlebar-theme", (_event, light, dockOpen) => {
  if (!win || win.isDestroyed() || process.platform !== "win32") return;
  // The overlay sits over the top-right column head: dock surface when the
  // dock is open, canvas surface when it is not — no visible seam block.
  const color = light ? (dockOpen ? "#e8e8e8" : "#efefef") : dockOpen ? "#272727" : "#202020";
  win.setTitleBarOverlay({
    color,
    symbolColor: light ? "#171717" : "#ffffff",
    height: 44,
  });
});

/** Open a local file with the OS default application (preview panel). */
ipcMain.handle("app:open-path", async (_event, target) => {
  if (typeof target !== "string" || !target.trim()) return "invalid path";
  return shell.openPath(target);
});

/** Buffered server stderr lines (startup diagnostics) for the renderer to pull. */
ipcMain.handle("app:server-stderr", () => serverStderrBuffer);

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
