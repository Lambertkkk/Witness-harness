/* Electron main process (CommonJS entry; package.json "main"). */
const {
  app,
  BrowserWindow,
  WebContentsView,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
  Menu,
  Tray,
} = require("electron");
const { spawn, fork } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { pathToFileURL } = require("node:url");
const crypto = require("node:crypto");
const https = require("node:https");
const {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let win = null;

/** System-tray lifecycle: closing the window hides it to the tray
 *  (the app — server, screenshot hotkey, terminals — keeps running
 *  in the background) unless the user turned that off or is really
 *  quitting. `quitting` distinguishes the two; tray menu and the
 *  Settings "退出" button are the explicit exit paths. */
let tray = null;
let quitting = false;
let closeToTray = true;

function trayIconPath() {
  const candidates = [
    app.isPackaged
      ? path.join(process.resourcesPath, "icon.png")
      : path.join(__dirname, "..", "build", "icon.png"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    return;
  }
  if (screenshotWin && !screenshotWin.isDestroyed() && screenshotWin.isVisible()) {
    screenshotWin.hide();
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray;
  const iconPath = trayIconPath();
  if (!iconPath) return null;
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) return null;
  tray = new Tray(icon);
  tray.setToolTip("Witness");
  const menu = Menu.buildFromTemplate([
    { label: "显示主窗口", click: () => showMainWindow() },
    { type: "separator" },
    { label: "退出 Witness", click: () => quitApp() },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => showMainWindow());
  return tray;
}

function destroyTray() {
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
}

/** IPC sender discipline: the full bridge is for the main window
 *  only; the screenshot overlay gets its own minimal preload and
 *  only its five channels. Any other frame (preview iframe, browser
 *  view) must never reach privileged handlers. */
function isMainSender(event) {
  return !!win && !win.isDestroyed() && event.sender === win.webContents;
}
function isScreenshotSender(event) {
  return (
    !!screenshotWin &&
    !screenshotWin.isDestroyed() &&
    event.sender === screenshotWin.webContents
  );
}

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
      // NOT the install dir: server-relative state (.harness/…)
      // would land in the replaced-on-upgrade resources tree.
      cwd: workspaceDir,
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
  pushServerStderr(`spawned server pid=${server.pid} args=${args.join(" ")}`);
  if (server.stdout) {
    // StringDecoder across chunks: Buffer.toString per chunk corrupts
    // any multibyte (CJK) character split at a pipe-chunk boundary
    // into replacement glyphs — at streaming rates that peppered the
    // transcript with garbled stretches. The decoder holds partial
    // sequences until the continuation bytes arrive.
    const decoder = new StringDecoder("utf8");
    server.stdout.on("data", (d) => {
      serverLineBuf += decoder.write(d);
      let nl;
      while ((nl = serverLineBuf.indexOf("\n")) >= 0) {
        const line = serverLineBuf.slice(0, nl).trim();
        serverLineBuf = serverLineBuf.slice(nl + 1);
        if (!line) continue;
        sendToRenderer("server:message", line);
      }
    });
  }
  const child = server;
  if (serverAliveTimer) clearTimeout(serverAliveTimer);
  serverAliveTimer = setTimeout(() => {
    // Survived long enough to count as healthy: forgive past crashes.
    serverRestartCount = 0;
  }, 15000);
  if (serverAliveTimer.unref) serverAliveTimer.unref();
  // A spawn failure (ENOENT etc.) emits 'error' and may never emit
  // 'exit' — previously the dead child kept the restart slot forever
  // (server non-null but killed) and the app stayed "connecting".
  // Route both through one guarded handler.
  let goneHandled = false;
  const onServerGone = (code) => {
    if (goneHandled) return;
    goneHandled = true;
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
  };
  child.on("exit", onServerGone);
  child.on("error", (err) => {
    pushServerStderr(`spawn error: ${String(err && err.message ? err.message : err)}`);
    onServerGone(-1);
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
  // Startup size follows the reference screenshot: a floating window
  // at roughly 70% of the display width and 73% of its height,
  // rather than a fixed pixel size that meant different things on
  // different monitors.
  const { width: workW, height: workH } = screen.getPrimaryDisplay().workAreaSize;
  const startW = Math.min(workW, Math.max(1000, Math.round(workW * 0.7)));
  const startH = Math.min(workH, Math.max(640, Math.round(workH * 0.73)));
  win = new BrowserWindow({
    width: startW,
    height: startH,
    minWidth: 1000,
    minHeight: 640,
    // Fully self-drawn chrome: frameless window, renderer draws its
    // own caption buttons (TopBar / dock head) so they follow the
    // theme exactly. The OS titleBarOverlay painted a visible patch
    // whose color never matched the themed surfaces.
    frame: false,
    show: false,
    trafficLightPosition: { x: 12, y: 12 },
    // No native File/Edit/View menu: the app has its own 38px titlebar and
    // stacking both would show two chrome rows (v2 §1).
    autoHideMenuBar: true,
    backgroundColor: "#efefef",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // Sandboxed renderer: the preload gets only the curated bridge
      // plus Chromium's sandboxed subset (ipcRenderer/contextBridge/
      // webUtils); a renderer compromise loses OS-process privileges.
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  // Dictation needs the microphone: allow media capture ONLY for our
  // own renderer. The embedded browser view shares the default
  // session, so without the webContents check any website the panel
  // loads could silently get mic/camera access.
  try {
    win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => {
      callback(permission === "media" && wc === win.webContents);
    });
  } catch {
    /* session API unavailable in this build */
  }
  const createdWindow = win;
  const sendMaximizeState = () => {
    if (!createdWindow.isDestroyed()) {
      createdWindow.webContents.send(
        "window:maximize-changed",
        createdWindow.isMaximized(),
      );
    }
  };
  createdWindow.on("maximize", sendMaximizeState);
  createdWindow.on("unmaximize", sendMaximizeState);
  // Close button / Alt+F4 / caption-close: hide to the tray and keep
  // running in the background (unless the user disabled it or a
  // real quit is in progress via tray menu / Settings / app.quit).
  createdWindow.on("close", (e) => {
    if (!quitting && closeToTray) {
      e.preventDefault();
      ensureTray();
      createdWindow.hide();
    }
  });
  createdWindow.on("closed", () => {
    destroyBrowserView();
    // Destroy the (hidden) screenshot overlay with the main window:
    // a lingering hidden BrowserWindow suppresses window-all-closed,
    // so the app would keep running invisibly, holding the
    // single-instance lock — every later shortcut click then quit
    // silently and the user could never bring the app back.
    if (screenshotWin && !screenshotWin.isDestroyed()) screenshotWin.destroy();
    screenshotWin = null;
    if (win === createdWindow) win = null;
  });
  // Reveal only when the renderer has painted something: avoids the
  // white-flash window that made startup feel slower than it was.
  // Fallback timer guarantees the window appears even if
  // ready-to-show never fires (failed load).
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
    // Pre-create the (hidden) screenshot overlay so its page is
    // loaded and its listener registered before the first click on
    // the camera button — otherwise the first capture raced page
    // load and the pushed frame was lost. Deferred past startup:
    // spawning a second renderer during launch competed with the
    // main renderer/server for CPU and made cold start feel stuck.
    // (The ready-handshake covers clicks that land before this.)
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      try {
        ensureScreenshotWindow();
      } catch {
        /* overlay is created lazily on first toggle if prewarm fails */
      }
    }, 3000).unref?.();
  });
  setTimeout(() => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show();
  }, 4000).unref?.();
  const isDev = process.env.NODE_ENV !== "production" && !app.isPackaged;
  if (isDev) win.loadURL("http://127.0.0.1:5173");
  else
    win
      .loadFile(path.join(__dirname, "..", "dist", "index.html"))
      .catch((err) =>
        safeWrite(process.stderr, `[renderer failed to load] ${String(err)}\n`),
      );
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(String(url ?? ""))) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  // The main window is the app shell: never let page content navigate
  // it away to a remote URL (the embedded browser view is the place
  // for web content).
  win.webContents.on("will-navigate", (event, url) => {
    const dev = process.env.NODE_ENV !== "production" && !app.isPackaged;
    let allowed = false;
    if (dev) {
      allowed = String(url).startsWith("http://127.0.0.1:5173/");
    } else {
      // Production: ONLY the exact packaged entry file (plus query/
      // hash). Any other file: URL would hand the full witness
      // bridge to attacker-written local HTML.
      try {
        const entry = pathToFileURL(
          path.join(__dirname, "..", "dist", "index.html"),
        ).href;
        const u = String(url);
        allowed = u === entry || u.startsWith(entry + "?") || u.startsWith(entry + "#");
      } catch {
        allowed = false;
      }
    }
    if (!allowed) event.preventDefault();
  });
  // Surface renderer failures instead of showing a silent blank window,
  // and offer a reload (sessions live server-side, so reload is safe).
  win.webContents.on("render-process-gone", (_e, details) => {
    safeWrite(process.stderr, `[renderer gone] ${JSON.stringify(details)}\n`);
    if (!win || win.isDestroyed() || serverQuitting) return;
    void dialog
      .showMessageBox(win, {
        type: "error",
        message: "界面进程异常退出",
        detail: "渲染进程已崩溃。重新加载界面可恢复（会话数据保存在本地服务中，不会丢失）。",
        buttons: ["重新加载", "关闭"],
        defaultId: 0,
      })
      .then(({ response }) => {
        if (response === 0 && win && !win.isDestroyed()) win.webContents.reload();
      })
      .catch(() => {});
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) =>
    safeWrite(process.stderr, `[load failed] ${code} ${desc} ${url}\n`),
  );
  win.webContents.on("console-message", (_e, level, message, line, source) => {
    safeWrite(process.stderr, `[renderer:${level}] ${source}:${line} ${message}\n`);
  });
}

/* ---------------- Built-in browser (embedded WebContentsView) ----------------
 * One embedded view lives inside the main window over the right dock's
 * browser panel. The renderer owns layout: it reports the panel
 * viewport's rect and the main process keeps the view glued to it.
 * The same control surface backs the UI toolbar and the model's
 * browser_* tools (routed renderer -> here via browser:control).
 * Page webContents get NO preload bridge — web content must never see
 * witness APIs. */

let browserView = null;
let browserHasLoaded = false;

function normalizeBrowserUrl(raw) {
  const input = String(raw ?? "").trim();
  if (!input) return "";
  // Scheme allowlist: web pages (http/https) and local files (the
  // model legitimately renders local HTML/images to inspect them —
  // the view has no preload bridge, so page JS reaches no witness
  // API). Script/data/embed schemes are never navigable targets.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(input)?.[1]?.toLowerCase();
  if (scheme) {
    return scheme === "http" || scheme === "https" || scheme === "file" ? input : "";
  }
  if (!/\s/.test(input) && input.includes(".")) return `https://${input}`;
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
}

/** Defense-in-depth fence for file: navigation in the embedded
 *  browser. The server tool layer also fences model navigations to
 *  workspace roots, but this main-process view is the actual load
 *  site (wc.loadURL bypasses Chromium's http→file block), so the
 *  fence must hold here too regardless of who asked: only files
 *  under userData or a renderer-registered workspace root load. */
const browserFileRoots = new Set();
function normalizeLocalPath(p) {
  return path.resolve(String(p)).replace(/\\/g, "/").toLowerCase();
}
function isAllowedBrowserFileUrl(rawUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(String(rawUrl)).pathname);
  } catch {
    return false;
  }
  // Windows file URLs: /C:/... -> C:/...
  const norm = pathname.replace(/\\/g, "/").replace(/^\/(?=[a-zA-Z]:\/)/, "").toLowerCase();
  const roots = [normalizeLocalPath(app.getPath("userData")), ...browserFileRoots];
  return roots.some((r) => norm === r || norm.startsWith(r + "/"));
}
ipcMain.on("browser:set-file-roots", (event, roots) => {
  if (!isMainSender(event)) return;
  if (!Array.isArray(roots)) return;
  browserFileRoots.clear();
  for (const r of roots) {
    if (typeof r !== "string" || !r.trim()) continue;
    try {
      browserFileRoots.add(normalizeLocalPath(r.trim()));
    } catch {
      /* ignore malformed root */
    }
  }
});

function browserState() {
  if (!browserView) {
    return { url: "", title: "", loading: false, canGoBack: false, canGoForward: false };
  }
  const wc = browserView.webContents;
  const nav = wc.navigationHistory;
  return {
    url: wc.getURL(),
    title: wc.getTitle(),
    loading: wc.isLoading(),
    canGoBack: nav.canGoBack(),
    canGoForward: nav.canGoForward(),
  };
}

function emitBrowserState() {
  sendToRenderer("browser:state", browserState());
}

function browserViewAlive() {
  // WebContentsView/View has no isDestroyed() of its own in Electron
  // 45 (that's BrowserWindow/WebContents) — calling it threw
  // "browserView.isDestroyed is not a function" on EVERY browser op
  // after the first, killing all model browser tools. Liveness is
  // the webContents' state.
  try {
    return (
      !!browserView &&
      !!browserView.webContents &&
      !browserView.webContents.isDestroyed()
    );
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * Browser private-network guard (audit M2)
 *
 * The server-side gate only sees the initial navigate. Page scripts,
 * <meta refresh>, links and 302 redirects can still point the embedded
 * browser at loopback/private/cloud-metadata endpoints, and a public
 * hostname may rebind to a private IP after the preflight. Enforce the
 * boundary at the network layer for the browser view's webContents only.
 * ------------------------------------------------------------------ */
const dnsPromises = require("node:dns").promises;
const browserWebContentsIds = new Set();
/** host -> expiry ms. Set only by an approved navigate (or manual browsing). */
const browserPrivateGrants = new Map();
/** host -> { private, expires } — avoids a DNS lookup on every request. */
const browserDnsCache = new Map();
const PRIVATE_GRANT_TTL_MS = 120_000;
const DNS_CACHE_TTL_MS = 60_000;
let browserUiMode = false; // true after a manual (UI) navigation

function parseIpv4Strict(host) {
  const parts = String(host).split(".");
  if (parts.length !== 4) return null;
  let addr = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    addr = ((addr << 8) | n) >>> 0;
  }
  return addr;
}

function isPrivateIpv4(addr) {
  const a = (addr >>> 24) & 0xff;
  const b = (addr >>> 16) & 0xff;
  const c = (addr >>> 8) & 0xff;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 240
  );
}

function parseIpv6Groups(raw) {
  let s = String(raw)
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  if (!s.includes(":")) return null;
  const v4 = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const ip = parseIpv4Strict(v4[2]);
    if (ip === null) return null;
    s = `${v4[1]}${((ip >>> 16) & 0xffff).toString(16)}:${(ip & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (part) => {
    if (!part) return [];
    const out = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = groups(halves[0] ?? "");
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = groups(halves[1] ?? "");
  if (!tail) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isPrivateIpv6(groups) {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] =
    groups;
  const embeddedV4 = ((g6 << 16) | g7) >>> 0;
  const zeroPrefix = (n) => {
    for (let i = 0; i < n; i++) if (groups[i] !== 0) return false;
    return true;
  };
  if (groups.every((g) => g === 0)) return true;
  if (zeroPrefix(7) && g7 === 1) return true;
  if (zeroPrefix(5) && (g5 === 0xffff || g5 === 0))
    return isPrivateIpv4(embeddedV4);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0)
    return isPrivateIpv4(embeddedV4);
  if (g0 === 0x2002) return true; // 6to4
  if (g0 === 0x2001 && g1 === 0x0000) return true; // Teredo
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // site-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  return false;
}

function isPrivateHostLiteral(host) {
  const h = String(host ?? "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!h) return true;
  const ip = parseIpv4Strict(h);
  if (ip !== null) return isPrivateIpv4(ip);
  if (h.includes(":")) {
    const groups = parseIpv6Groups(h);
    return groups === null ? true : isPrivateIpv6(groups);
  }
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa")
  );
}

function browserHostFromUrl(raw) {
  try {
    const u = new URL(String(raw));
    return (u.hostname || "")
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    return "";
  }
}

function grantPrivateHost(host) {
  if (host) browserPrivateGrants.set(host, Date.now() + PRIVATE_GRANT_TTL_MS);
}

function isPrivateHostGranted(host) {
  const until = browserPrivateGrants.get(host);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    browserPrivateGrants.delete(host);
    return false;
  }
  return true;
}

async function classifyBrowserHost(host) {
  const now = Date.now();
  const cached = browserDnsCache.get(host);
  if (cached && cached.expires > now) return cached.private;
  let privateHost = true; // fail closed
  let timer;
  try {
    const rows = await Promise.race([
      dnsPromises.lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("dns timeout")), 1500);
      }),
    ]);
    privateHost =
      rows.length === 0 ||
      rows.some((r) => {
        const ip = parseIpv4Strict(r.address);
        if (ip !== null) return isPrivateIpv4(ip);
        const groups = parseIpv6Groups(r.address);
        return groups === null ? true : isPrivateIpv6(groups);
      });
  } catch {
    privateHost = true;
  } finally {
    if (timer) clearTimeout(timer);
  }
  browserDnsCache.set(host, { private: privateHost, expires: now + DNS_CACHE_TTL_MS });
  return privateHost;
}

function installBrowserNetworkGuard() {
  try {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
      (details, callback) => {
        if (!browserWebContentsIds.has(details.webContentsId)) return callback({});
        const host = browserHostFromUrl(details.url);
        if (!host) return callback({ cancel: true });
        if (isPrivateHostLiteral(host)) {
          if (isPrivateHostGranted(host) || browserUiMode) return callback({});
          return callback({ cancel: true });
        }
        // Public-looking hostname: resolve before allowing. Electron keeps the
        // request pending until the callback fires; fail closed on timeout.
        classifyBrowserHost(host).then((privateHost) => {
          if (!privateHost) return callback({});
          if (isPrivateHostGranted(host) || browserUiMode) return callback({});
          callback({ cancel: true });
        });
      },
    );
  } catch (err) {
    safeWrite(process.stderr, `[browser network guard] install failed: ${err?.message || err}\n`);
  }
}

function ensureBrowserView() {
  // A crashed/destroyed view must not be handed out again: every
  // caller would keep talking to a dead webContents.
  if (browserViewAlive()) return browserView;
  if (browserView) {
    // Detach the dead view from the window so it doesn't linger as
    // an invisible child intercepting layout/hit-testing.
    try {
      win?.contentView.removeChildView(browserView);
    } catch {
      /* already detached */
    }
    browserHasLoaded = false;
  }
  browserView = null;
  const view = new WebContentsView({
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  browserView = view;
  const wc = view.webContents;
  browserWebContentsIds.add(wc.id);
  wc.setWindowOpenHandler(({ url }) => {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(String(url ?? ""))?.[1]?.toLowerCase();
    if (scheme === "http" || scheme === "https") {
      void wc.loadURL(url).catch(() => {});
    } else if (scheme === "file") {
      // Page-initiated file: popups/loads are fenced here (see
      // isAllowedBrowserFileUrl) — a main-process loadURL bypasses
      // Chromium's http→file block.
      if (isAllowedBrowserFileUrl(url)) {
        void wc.loadURL(url).catch(() => {});
      }
    }
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    // In-page link/redirect to a fenced-out file: page — block here
    // too (Chromium generally blocks http→file, but a file: page
    // navigating sideways must stay inside the fence).
    if (/^file:/i.test(String(url ?? "")) && !isAllowedBrowserFileUrl(url)) {
      e.preventDefault();
    }
  });
  wc.on("did-finish-load", () => {
    browserHasLoaded = true;
  });
  wc.on("did-navigate", emitBrowserState);
  wc.on("did-navigate-in-page", emitBrowserState);
  wc.on("page-title-updated", emitBrowserState);
  wc.on("did-start-loading", emitBrowserState);
  wc.on("did-stop-loading", emitBrowserState);
  wc.on("did-fail-load", (_e, code, desc) => {
    safeWrite(process.stderr, `[browser load failed] ${code} ${desc}\n`);
    emitBrowserState();
  });
  wc.once("destroyed", () => {
    // A crashed view must reset the loaded flag and detach, or the
    // next ensure would skip the recovery load / reuse stale state.
    browserWebContentsIds.delete(wc.id);
    if (browserView === view) {
      browserView = null;
      browserHasLoaded = false;
    }
    try {
      win?.contentView.removeChildView(view);
    } catch {
      /* already detached */
    }
  });
  if (win && !win.isDestroyed()) {
    win.contentView.addChildView(view);
    // Start hidden at dock-sized bounds: the page still lays out (so
    // background screenshots/snapshots are real), but nothing paints
    // until the renderer's panel reports visible bounds. Model-driven
    // browsing must not pop a view over the conversation by default.
    view.setVisible(false);
    try {
      const { width, height } = win.getContentBounds();
      view.setBounds({
        x: Math.max(0, width - 440),
        y: 44,
        width: Math.min(440, width),
        height: Math.max(0, height - 44),
      });
    } catch {
      /* panel will set bounds */
    }
  }
  return view;
}

/**
 * Background browsing needs a real layout size even while hidden:
 * a zero-size view captures blank screenshots. If the panel has
 * zeroed the bounds (dock closed), restore dock-sized bounds while
 * keeping the view invisible; a visible panel's bounds are untouched.
 */
function ensureUsableBrowserBounds() {
  const view = ensureBrowserView();
  try {
    const b = view.getBounds();
    if (b.width >= 10 && b.height >= 10) return;
    if (!win || win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    view.setBounds({
      x: Math.max(0, width - 440),
      y: 44,
      width: Math.min(440, width),
      height: Math.max(0, height - 44),
    });
    view.setVisible(false);
  } catch {
    /* best effort — ops below still run */
  }
}

function destroyBrowserView() {
  if (!browserView) return;
  try {
    browserView.webContents.close();
  } catch {
    /* already gone */
  }
  browserView = null;
  browserHasLoaded = false;
}

/**
 * executeJavaScript on a fresh WebContentsView that has never finished
 * a load never resolves (verified live in a minimal Electron probe:
 * times out on the initial about:blank, works immediately after an
 * explicit loadURL completes). Force one completed load before any
 * script execution, wait out an in-flight load, and bound the whole
 * thing so a stuck page can never hang the control channel.
 */
async function execInPage(code) {
  const view = ensureBrowserView();
  const wc = view.webContents;
  if (wc.isLoading()) await waitForBrowserIdle();
  if (!browserHasLoaded) {
    await wc.loadURL("about:blank").catch(() => {});
    browserHasLoaded = true;
  }
  if (wc.isLoading()) throw new Error("页面仍在加载中，请稍后再试");
  let timer;
  try {
    return await Promise.race([
      wc.executeJavaScript(code, true),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("页面脚本执行超时（页面可能仍在加载或无响应）")),
          10000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function applyBrowserBounds(bounds, visible) {
  const view = ensureBrowserView();
  if (!win || win.isDestroyed()) return;
  if (!win.contentView.children.includes(view)) win.contentView.addChildView(view);
  const num = (v, fallback) => (Number.isFinite(v) ? Number(v) : fallback);
  const width = Math.max(0, Math.round(num(bounds?.width, 0)));
  const height = Math.max(0, Math.round(num(bounds?.height, 0)));
  view.setBounds({
    x: Math.max(0, Math.round(num(bounds?.x, 0))),
    y: Math.max(0, Math.round(num(bounds?.y, 0))),
    width,
    height,
  });
  view.setVisible(visible !== false && width > 0 && height > 0);
}

function waitForBrowserIdle(timeoutMs = 15000) {
  return new Promise((resolve) => {
    const wc = browserView?.webContents;
    if (!wc || !wc.isLoading()) return resolve();
    const cleanup = () => {
      clearTimeout(timer);
      wc.off("did-stop-loading", onDone);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    wc.on("did-stop-loading", onDone);
  });
}

async function browserScreenshot() {
  const view = ensureBrowserView();
  const image = await view.webContents.capturePage();
  const dir = path.join(app.getPath("userData"), "workspace", "screenshots");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(dir, `browser-${stamp}.png`);
  writeFileSync(file, image.toPNG());
  return { path: file, url: view.webContents.getURL(), title: view.webContents.getTitle() };
}

const BROWSER_SNAPSHOT_SCRIPT = `(() => {
  const text = (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 8000);
  const els = [...document.querySelectorAll("a,button,input,textarea,select,[role='button']")]
    .slice(0, 80)
    .map((el, i) => ({
      i,
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.value || el.getAttribute("aria-label") || el.placeholder || "").trim().slice(0, 80),
      href: el.href || undefined,
      id: el.id || undefined,
      name: el.getAttribute("name") || undefined,
    }));
  return { title: document.title, url: location.href, text, elements: els };
})()`;

async function browserControl(op, args = {}) {
  ensureUsableBrowserBounds();
  const view = ensureBrowserView();
  const wc = view.webContents;
  const nav = wc.navigationHistory;
  switch (op) {
    case "navigate": {
      const url = normalizeBrowserUrl(args.url ?? args.href);
      if (url && /^file:/i.test(url) && !isAllowedBrowserFileUrl(url)) {
        return {
          error: `拒绝用内置浏览器打开工作区外的本地文件：${url}（只允许工作区/信任目录与应用数据目录内的文件）`,
        };
      }
      // Audit M2: the server passes allowPrivate=true only for an explicitly
      // approved target (including a public-looking hostname that resolves
      // into a private range), false for a model navigation to a public
      // target, and undefined for a manual navigation from the UI.
      browserPrivateGrants.clear();
      browserUiMode = args.allowPrivate === undefined;
      const navHost = browserHostFromUrl(url);
      if (args.allowPrivate === true) {
        grantPrivateHost(navHost);
      } else if (!browserUiMode && navHost && isPrivateHostLiteral(navHost)) {
        return {
          error: `拒绝用内置浏览器打开本机/内网地址：${url}（请先在会话中批准该地址）`,
        };
      }
      if (url) {
        void wc.loadURL(url).catch(() => {});
        await waitForBrowserIdle();
      }
      return browserState();
    }
    case "back":
      if (nav.canGoBack()) nav.back();
      await waitForBrowserIdle();
      return browserState();
    case "forward":
      if (nav.canGoForward()) nav.forward();
      await waitForBrowserIdle();
      return browserState();
    case "reload":
      wc.reload();
      await waitForBrowserIdle();
      return browserState();
    case "stop":
      wc.stop();
      return browserState();
    case "state":
      return browserState();
    case "screenshot":
      return browserScreenshot();
    case "snapshot":
      return execInPage(BROWSER_SNAPSHOT_SCRIPT);
    case "eval": {
      const code = String(args.code ?? args.script ?? "");
      if (!code.trim()) throw new Error("browser eval requires code");
      try {
        const result = await execInPage(code);
        const text = typeof result === "string" ? result : JSON.stringify(result ?? null);
        return { result: String(text ?? "").slice(0, 8000) };
      } catch (err) {
        return { error: String(err?.message ?? err) };
      }
    }
    default:
      throw new Error(`unknown browser op: ${op}`);
  }
}

// NOTE: set-bounds is fire-and-forget (ipcRenderer.send), so it must be
// an `on` listener — registering it with `handle` silently drops every
// bounds update and leaves the view at its creation rect (covering the
// panel toolbar), which is exactly the bug this fixes.
ipcMain.on("browser:set-bounds", (event, bounds, visible) => {
  if (!isMainSender(event)) return;
  applyingBrowserBoundsSafe(bounds, visible);
});

function applyingBrowserBoundsSafe(bounds, visible) {
  try {
    applyBrowserBounds(bounds, visible);
  } catch {
    /* view/window mid-teardown */
  }
}

ipcMain.handle("browser:control", (event, op, args) =>
  isMainSender(event) ? browserControl(op, args ?? {}) : { error: "unauthorized sender" },
);

/* ---------------- Region screenshot (QQ/WeChat style) ----------------
 * Ctrl+Alt+A toggles a fullscreen transparent overlay (its own tiny
 * vanilla page, no React bundle parse on the hot path). The window is
 * created once and reused; each invocation captures the primary
 * display via desktopCapturer and pushes the JPEG to the overlay. */
let screenshotWin = null;
let screenshotHotkeyOn = false;
let screenshotPayload = null;
let screenshotPayloadSeq = 0;
let screenshotReadyPromise = null;
let screenshotReadyResolve = null;

function ensureScreenshotWindow() {
  if (screenshotWin && !screenshotWin.isDestroyed()) return screenshotWin;
  screenshotReadyPromise = new Promise((res) => {
    screenshotReadyResolve = res;
  });
  screenshotWin = new BrowserWindow({
    frame: false,
    transparent: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      // Dedicated minimal preload (screenshot actions only) — never
      // the full main-window bridge.
      preload: path.join(__dirname, "preload-screenshot.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  screenshotWin.loadFile(path.join(__dirname, "screenshot.html")).catch(() => {});
  screenshotWin.on("closed", () => {
    screenshotWin = null;
  });
  return screenshotWin;
}

async function toggleScreenshot() {
  const w = ensureScreenshotWindow();
  if (w.isVisible()) {
    // Toggling off also clears the page selection so a stale box can
    // never be sitting there when the overlay next appears.
    if (screenshotPayload) {
      w.webContents.send("screenshot:show", {
        seq: screenshotPayloadSeq,
        ...screenshotPayload,
        reset: true,
      });
    }
    w.hide();
    return;
  }
  const display = screen.getPrimaryDisplay();
  w.setBounds(display.bounds);
  // Repeat captures reveal instantly on the PREVIOUS frame (same
  // display geometry, so selection coordinates stay valid); the
  // fresh capture swaps in when it lands, preserving any selection
  // already started. This removes the capture+encode+decode pause
  // from every screenshot after the first.
  const hasPrev = !!screenshotPayload;
  if (hasPrev) {
    w.webContents.send("screenshot:show", {
      seq: screenshotPayloadSeq,
      ...screenshotPayload,
      reset: true,
    });
    w.show();
    w.focus();
    // The fresh capture must NOT include this overlay: the screen
    // capture would bake in the previous frame (the window shows an
    // <img> of it) plus the dim mask, making every repeat screenshot
    // darker than the last. Hide for the capture, re-show after.
    w.hide();
  }
  const scale = display.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    },
    fetchWindowIcons: false,
  });
  const src =
    sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
  if (!src || w.isDestroyed()) {
    if (hasPrev && !w.isDestroyed()) {
      w.show();
      w.focus();
    }
    return;
  }
  const dataUrl =
    "data:image/jpeg;base64," + src.thumbnail.toJPEG(85).toString("base64");
  screenshotPayload = {
    dataUrl,
    width: display.bounds.width,
    height: display.bounds.height,
  };
  const seq = ++screenshotPayloadSeq;
  // Wait for the overlay page to signal it registered its listener
  // (screenshot:ready) before pushing — on first creation the page
  // is still loading and an immediate send was silently lost, leaving
  // an invisible-but-blocking window the user could not drag on.
  if (screenshotReadyPromise) {
    await Promise.race([
      screenshotReadyPromise,
      new Promise((r) => setTimeout(r, 2000)),
    ]);
  }
  if (w.isDestroyed()) return;
  w.webContents.send("screenshot:show", { seq, ...screenshotPayload });
  w.show();
  w.focus();
}

ipcMain.handle("screenshot:ready", (event) => {
  if (!isScreenshotSender(event)) return null;
  screenshotReadyResolve?.();
  return screenshotPayload ? { seq: screenshotPayloadSeq, ...screenshotPayload } : null;
});

let screenshotAccelerator = null;
const SCREENSHOT_ACCELERATOR_CANDIDATES = [
  // Ctrl+Alt+A is QQ's screenshot chord and Alt+A is WeChat's: using
  // either made both overlays open at once (QQ's window stacked on
  // ours, stealing the confirm click). Prefer an unclaimed chord;
  // fall back through the classics only if it is taken too.
  "CommandOrControl+Alt+Shift+A",
  "CommandOrControl+Alt+A",
  "Alt+A",
];

ipcMain.handle("screenshot:set-hotkey", (event, enabled) => {
  if (!isMainSender(event)) return false;
  try {
    if (enabled) {
      if (!screenshotHotkeyOn) {
        // Walk the candidate chords (see list above for why the
        // QQ/WeChat chords are last resorts) instead of silently
        // having no hotkey when the first choice is taken.
        for (const acc of SCREENSHOT_ACCELERATOR_CANDIDATES) {
          if (
            globalShortcut.register(acc, () => {
              void toggleScreenshot().catch(() => {});
            })
          ) {
            screenshotHotkeyOn = true;
            screenshotAccelerator = acc;
            break;
          }
        }
      }
    } else if (screenshotHotkeyOn) {
      if (screenshotAccelerator) globalShortcut.unregister(screenshotAccelerator);
      screenshotHotkeyOn = false;
      screenshotAccelerator = null;
    }
    return screenshotHotkeyOn ? screenshotAccelerator : false;
  } catch {
    return false;
  }
});

ipcMain.handle("screenshot:toggle", (event) => {
  if (!isMainSender(event)) return false;
  void toggleScreenshot().catch(() => {});
  return true;
});

ipcMain.handle("screenshot:close", (event) => {
  if (!isScreenshotSender(event)) return false;
  screenshotWin?.hide();
  return true;
});

ipcMain.handle("screenshot:copy", (event, dataUrl) => {
  if (!isScreenshotSender(event)) return false;
  const png = nativeImage.createFromDataURL(String(dataUrl ?? "")).toPNG();
  // Electron 45 removed clipboard.writeImage/write({image}): image
  // writes now go through clipboard.write([ClipboardItem]) with PNG
  // bytes. Verified against the 45.7 runtime (Buffer and Blob
  // payloads both land on the OS clipboard).
  if (typeof ClipboardItem === "function") {
    clipboard.write([new ClipboardItem({ "image/png": png })]);
  } else if (typeof clipboard.writeImage === "function") {
    clipboard.writeImage(nativeImage.createFromDataURL(String(dataUrl ?? "")));
  }
  return true;
});

ipcMain.handle("screenshot:save", async (event, dataUrl) => {
  if (!isScreenshotSender(event)) return false;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  // The always-on-top overlay would cover the native dialog (it felt
  // like Save did nothing). Hide first; re-show on cancel so the
  // selection survives, matching QQ/WeChat behavior.
  screenshotWin?.hide();
  const res = await dialog.showSaveDialog({
    defaultPath: `screenshot-${stamp}.png`,
    filters: [{ name: "PNG 图片", extensions: ["png"] }],
  });
  if (res.canceled || !res.filePath) {
    if (screenshotWin && !screenshotWin.isDestroyed()) {
      screenshotWin.show();
      screenshotWin.focus();
    }
    return false;
  }
  writeFileSync(
    res.filePath,
    nativeImage.createFromDataURL(String(dataUrl ?? "")).toPNG(),
  );
  return true;
});

ipcMain.handle("screenshot:pin", (event, dataUrl, w, h) => {
  if (!isScreenshotSender(event)) return false;
  // Validate BEFORE creating the frameless always-on-top window: an
  // invalid payload must never spawn a blank window the user cannot
  // dismiss (no taskbar entry, no frame buttons).
  const safeDataUrl = String(dataUrl ?? "");
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(safeDataUrl)) return false;
  const width = Math.max(80, Math.min(560, Math.round(Number(w) || 320)));
  const height = Math.max(60, Math.round((Number(h) || 200) * (width / Math.max(1, Number(w) || 1))));
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const pin = new BrowserWindow({
    width,
    height,
    x: wa.x + wa.width - width - 16,
    y: wa.y + wa.height - height - 16,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    backgroundColor: "#111113",
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // The data URL was validated above (exact base64-PNG shape) and is
  // the only interpolation. CSP keeps the page inert except the
  // inline close handler — script-src 'unsafe-inline' is required for
  // that onclick; without it default-src 'none' silently disables
  // the ✕ button on an undecorated always-on-top window.
  const html =
    "<!doctype html><html><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\"></head><body style='margin:0;background:#111;display:flex;align-items:center;justify-content:center;height:100vh;-webkit-app-region:drag'>" +
    "<img src='" + safeDataUrl + "' style='width:100%;height:100%;object-fit:contain' draggable='false'>" +
    "<span onclick='window.close()' title='关闭' style='position:fixed;top:6px;right:8px;color:#fff;background:rgba(0,0,0,.55);border-radius:6px;padding:2px 8px;font:12px system-ui;cursor:pointer;-webkit-app-region:no-drag'>✕</span>" +
    "</body></html>";
  pin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => {});
  return true;
});

app.on("will-quit", () => {
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* noop */
  }
  stopVoiceWorker();
});

// Clipboard writes go through main: renderer navigator.clipboard is
// subject to the session permission handler + focus rules and
// silently failed in this app (copy buttons appeared inert).
ipcMain.handle("clipboard:write", (event, text) => {
  if (!isMainSender(event)) return false;
  clipboard.writeText(String(text ?? ""));
  return true;
});

/** Secret at-rest encryption for provider API keys (DPAPI on Windows
 *  via safeStorage). Keys live encrypted in localStorage; decryption
 *  is synchronous so the adapter's sync send path keeps working. */
ipcMain.handle("secrets:encrypt", (event, text) => {
  if (!isMainSender(event)) return null;
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    const plain = String(text ?? "");
    if (!plain) return null;
    return "enc:v1:" + safeStorage.encryptString(plain).toString("base64");
  } catch {
    return null;
  }
});
ipcMain.on("secrets:decrypt-sync", (event, blob) => {
  if (!isMainSender(event)) { event.returnValue = null; return; }
  try {
    event.returnValue =
      typeof blob === "string" && blob && safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(Buffer.from(blob, "base64"))
        : null;
  } catch {
    event.returnValue = null;
  }
});
ipcMain.handle("browser:state", (event) =>
  isMainSender(event) ? browserState() : { error: "unauthorized sender" },
);
ipcMain.handle("browser:screenshot", (event) =>
  isMainSender(event) ? browserScreenshot() : { error: "unauthorized sender" },
);
ipcMain.handle("app:open-external", (event, url) => {
  if (!isMainSender(event)) return Promise.resolve();
  // Scheme allowlist: page-controlled URLs must never reach OS
  // protocol handlers (ms-*, file:, custom app schemes…).
  const u = String(url ?? "").trim();
  if (!/^(https?|mailto):/i.test(u)) return Promise.resolve();
  return shell.openExternal(u);
});
ipcMain.handle("app:reveal", (event, target) => {
  if (!isMainSender(event)) return;
  const raw = typeof target === "string" ? target.trim().replace(/[. ]+$/, "") : "";
  // Absolute local paths only (no relative/app-cwd resolution, no UNC share roots trickery).
  if (!raw || !/^[a-zA-Z]:[\\/]/.test(raw)) return;
  shell.showItemInFolder(raw);
});
/* Clipboard-pasted files (screenshots) have no on-disk path:
 * webUtils.getPathForFile returns "" for them, and the renderer used
 * to fall back to the bare file name ("image.png"), which the server
 * then silently dropped (no such file) — the sent image never reached
 * the session log or the model. Materialize the bytes here instead so
 * the attachment is a real file from the start. */
ipcMain.handle("attachments:save-file", (event, name, data) => {
  if (!isMainSender(event)) return null;
  const buf = Buffer.isBuffer(data)
    ? data
    : data instanceof ArrayBuffer
      ? Buffer.from(data)
      : Array.isArray(data)
        ? Buffer.from(data)
        : null;
  if (!buf || buf.length === 0 || buf.length > 25 * 1024 * 1024) {
    throw new Error("attachment bytes missing or too large");
  }
  const rawName = path.basename(typeof name === "string" ? name : "pasted-file");
  // Extension allowlist: materialized attachments must never land on
  // disk as executables/scripts under a pasted file's name.
  const ATTACH_EXTS = new Set([
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif",
    ".pdf", ".txt", ".md", ".csv", ".json", ".log",
  ]);
  const rawExt = path.extname(rawName).toLowerCase().slice(0, 8);
  const ext = ATTACH_EXTS.has(rawExt) ? rawExt : ".bin";
  const stem =
    path.basename(rawName, path.extname(rawName)).replace(/[^\w.-]+/g, "_").slice(0, 40) ||
    "pasted";
  const dir = path.join(app.getPath("userData"), "attachments");
  mkdirSync(dir, { recursive: true });
  const file = `${stem}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}${ext}`;
  const full = path.join(dir, file);
  writeFileSync(full, buf);
  return full;
});
ipcMain.handle("app:pick-file", async (event, kind) => {
  if (!isMainSender(event)) return null;
  const res = await dialog.showOpenDialog({
    properties: ["openFile"],
    filters:
      kind === "bin"
        ? [{ name: "可执行文件", extensions: ["exe"] }]
        : [{ name: "ONNX 模型", extensions: ["onnx"] }],
  });
  return res.canceled ? null : (res.filePaths[0] ?? null);
});

/* ---- Voice dictation: local SenseVoice via sherpa-onnx — the same
 * engine/model family DeepSeek Harness bundles
 * (dsh-experimental-speech-to-text-sensevoice): SenseVoiceSmall INT8
 * ONNX + Silero VAD, inference in a disposable Electron-as-Node
 * subprocess (onnxruntime hangs inside utilityProcess services —
 * verified live; DSH likewise uses a managed subprocess). Models
 * download on demand to userData/models/sensevoice with sha256
 * verification from hf-mirror / huggingface. The Web Speech API
 * cannot be used here (Electron lacks Google's speech service). ---- */
const SENSEVOICE_ASSETS = [
  {
    name: "model.int8.onnx",
    repoPath:
      "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx",
    bytes: 239233841,
    sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    vad: false,
  },
  {
    name: "tokens.txt",
    repoPath:
      "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt",
    bytes: 315894,
    sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    vad: false,
  },
  {
    name: "silero_vad.onnx",
    repoPath: "csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx",
    bytes: 1807522,
    sha256: "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28",
    vad: true,
  },
];

function senseVoicePaths() {
  const modelsDir = path.join(app.getPath("userData"), "models");
  const dir = path.join(modelsDir, "sensevoice");
  return {
    dir,
    model: path.join(dir, "model.int8.onnx"),
    tokens: path.join(dir, "tokens.txt"),
    vad: path.join(modelsDir, "silero_vad.onnx"),
  };
}

function senseVoiceAssetDest(asset) {
  const p = senseVoicePaths();
  return asset.vad ? p.vad : path.join(p.dir, asset.name);
}

function senseVoiceReady() {
  return SENSEVOICE_ASSETS.every((asset) => {
    const dest = senseVoiceAssetDest(asset);
    return existsSync(dest) && statSync(dest).size === asset.bytes;
  });
}

/* Voice worker lifecycle: lazy fork on first transcribe, kept warm
 * for 5 minutes after last use (DSH parity), sequential requests. */
let voiceWorker = null;
let voiceWorkerReadyPromise = null;
let voiceWorkerResolve = null;
let voiceWorkerReject = null;
const voicePending = new Map();
let voiceSeq = 0;
let voiceIdleTimer = null;
let voiceChain = Promise.resolve();
let voiceStreamStartResolve = null;
let voiceStreamFinalResolve = null;

function resetVoiceIdleTimer() {
  if (voiceIdleTimer) clearTimeout(voiceIdleTimer);
  voiceIdleTimer = setTimeout(() => stopVoiceWorker(), 300_000);
  voiceIdleTimer.unref?.();
}

function stopVoiceWorker() {
  if (voiceIdleTimer) {
    clearTimeout(voiceIdleTimer);
    voiceIdleTimer = null;
  }
  const child = voiceWorker;
  voiceWorker = null;
  voiceWorkerReadyPromise = null;
  voiceWorkerResolve = null;
  voiceWorkerReject = null;
  for (const [, entry] of voicePending) {
    clearTimeout(entry.timer);
    entry.reject(new Error("语音引擎已停止"));
  }
  voicePending.clear();
  try {
    child?.kill();
  } catch {
    /* already gone */
  }
}

function ensureVoiceWorker() {
  if (voiceWorker && voiceWorkerReadyPromise) return voiceWorkerReadyPromise;
  const paths = senseVoicePaths();
  const child = fork(path.join(__dirname, "voice-worker.cjs"), [], {
    execPath: process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    // 'advanced' (V8 structured serialize) is REQUIRED for PCM
    // ArrayBuffer chunks: the default JSON serialization silently
    // turns them into {} and the worker receives no audio at all.
    serialization: "advanced",
  });
  voiceWorker = child;
  child.stderr?.on("data", (d) => {
    safeWrite(process.stderr, `[voice-worker] ${String(d).trim().slice(0, 400)}\n`);
  });
  voiceWorkerReadyPromise = new Promise((resolve, reject) => {
    voiceWorkerResolve = resolve;
    voiceWorkerReject = reject;
  });
  child.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "hello") {
      child.send({ type: "init", model: paths.model, tokens: paths.tokens, vad: paths.vad });
    } else if (msg.type === "stream-started") {
      voiceStreamStartResolve?.();
      voiceStreamStartResolve = null;
    } else if (msg.type === "stream-update") {
      sendToRenderer("voice:stream-update", {
        committed: String(msg.committed ?? ""),
        provisional: String(msg.provisional ?? ""),
      });
    } else if (msg.type === "stream-final") {
      voiceStreamFinalResolve?.(String(msg.text ?? ""));
      voiceStreamFinalResolve = null;
    } else if (msg.type === "ready") {
      voiceWorkerResolve?.();
      voiceWorkerResolve = null;
      voiceWorkerReject = null;
    } else if (msg.type === "result" || msg.type === "error") {
      const entry = voicePending.get(msg.id);
      if (!entry) return;
      voicePending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.type === "result") entry.resolve(String(msg.text ?? ""));
      else entry.reject(new Error(String(msg.message ?? "语音识别失败")));
    }
  });
  const onGone = () => {
    if (voiceWorker === child) {
      stopVoiceWorker();
      voiceWorkerReject?.(new Error("语音引擎意外退出"));
      voiceWorkerReject = null;
    }
  };
  child.on("exit", onGone);
  child.on("error", onGone);
  return voiceWorkerReadyPromise;
}

function transcribeViaWorker(wavPath, language) {
  // Serialize: sherpa recognizer is single-session; queue in arrival order.
  const run = async () => {
    if (!senseVoiceReady()) {
      throw new Error("未找到 SenseVoice 模型，请在「设置 → 通用 → 语音输入」里下载模型");
    }
    await ensureVoiceWorker();
    const id = ++voiceSeq;
    const lang = language === "zh" || language === "en" ? language : "auto";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        voicePending.delete(id);
        reject(new Error("转写超时（120s），请重试"));
      }, 120_000);
      timer.unref?.();
      voicePending.set(id, { resolve, reject, timer });
      voiceWorker.send({ type: "transcribe", id, wavPath, language: lang });
    });
  };
  const result = voiceChain.then(run, run);
  voiceChain = result.catch(() => {});
  result.then(resetVoiceIdleTimer, resetVoiceIdleTimer);
  return result;
}

ipcMain.handle("voice:status", (event) => {
  if (!isMainSender(event)) return null;
  const paths = senseVoicePaths();
  return {
    engine: "sensevoice",
    modelReady: senseVoiceReady(),
    modelPath: paths.model,
    tokensPath: paths.tokens,
    vadPath: paths.vad,
    engineRunning: !!voiceWorker,
  };
});

/* Streaming dictation: renderer feeds PCM16 chunks as they're
 * captured; the worker VAD-segments live and streams committed +
 * provisional text back via "voice:stream-update" pushes. */
ipcMain.handle("voice:stream-start", async (event, args) => {
  if (!isMainSender(event)) return false;
  if (!senseVoiceReady()) {
    throw new Error("未找到 SenseVoice 模型，请在「设置 → 通用 → 语音输入」里下载模型");
  }
  await ensureVoiceWorker();
  const language = args?.language === "zh" || args?.language === "en" ? args.language : "auto";
  const started = new Promise((res) => {
    voiceStreamStartResolve = res;
    setTimeout(() => {
      if (voiceStreamStartResolve === res) {
        voiceStreamStartResolve = null;
        res();
      }
    }, 3000).unref?.();
  });
  voiceWorker.send({ type: "stream-start", language });
  await started;
  return true;
});

ipcMain.on("voice:stream-chunk", (event, samples) => {
  if (!isMainSender(event)) return;
  if (!voiceWorker || !(samples instanceof ArrayBuffer) || samples.byteLength === 0) return;
  try {
    voiceWorker.send({ type: "stream-chunk", samples });
  } catch {
    /* worker died mid-stream; stop path will surface no text */
  }
});

ipcMain.handle("voice:stream-stop", async (event) => {
  if (!isMainSender(event)) return { text: "" };
  if (!voiceWorker) return { text: "" };
  const final = new Promise((res) => {
    voiceStreamFinalResolve = res;
    setTimeout(() => {
      if (voiceStreamFinalResolve === res) {
        voiceStreamFinalResolve = null;
        res("");
      }
    }, 8000).unref?.();
  });
  voiceWorker.send({ type: "stream-stop" });
  const text = await final;
  resetVoiceIdleTimer();
  return { text };
});

ipcMain.on("voice:stream-cancel", (event) => {
  if (!isMainSender(event)) return undefined;
  try {
    voiceWorker?.send({ type: "stream-cancel" });
  } catch {
    /* already gone */
  }
});

ipcMain.handle("voice:transcribe", async (event, args) => {
  if (!isMainSender(event)) throw new Error("unauthorized sender");
  if (!senseVoiceReady()) {
    throw new Error("未找到 SenseVoice 模型，请在「设置 → 通用 → 语音输入」里下载模型");
  }
  const data = Buffer.from(args?.data ?? new ArrayBuffer(0));
  if (!data.length) throw new Error("录音为空");
  // 90s of 16kHz WAV is ~3MB; anything far beyond that is not a clip.
  if (data.length > 64 * 1024 * 1024) throw new Error("录音数据过大");
  const dir = path.join(app.getPath("userData"), "voice");
  mkdirSync(dir, { recursive: true });
  const wavPath = path.join(dir, `rec-${Date.now()}.wav`);
  writeFileSync(wavPath, data);
  try {
    return { text: await transcribeViaWorker(wavPath, args?.language) };
  } finally {
    try {
      unlinkSync(wavPath);
    } catch {
      /* already gone */
    }
  }
});

let downloadAbortRequested = false;

const MODEL_DOWNLOAD_HOSTS = (host) =>
  host === "hf-mirror.com" ||
  host === "huggingface.co" ||
  host.endsWith(".huggingface.co") ||
  host.endsWith(".hf.co");

function downloadToFile(url, dest, redirects = 0, maxBytes = Infinity) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error("下载地址无效"));
      return;
    }
    if (parsed.protocol !== "https:" || !MODEL_DOWNLOAD_HOSTS(parsed.hostname)) {
      reject(new Error(`拒绝下载到非白名单主机：${parsed.hostname || url}`));
      return;
    }
    const req = https.get(parsed, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 5) {
          reject(new Error("下载重定向过多"));
          return;
        }
        resolve(downloadToFile(res.headers.location, dest, redirects + 1, maxBytes));
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`下载失败 HTTP ${res.statusCode}`));
        return;
      }
      const total = Number(res.headers["content-length"] ?? 0);
      if (total > maxBytes) {
        reject(new Error(`模型文件超出预期大小（${total} bytes），已拒绝下载`));
        return;
      }
      let received = 0;
      let lastSent = 0;
      const file = createWriteStream(dest);
      res.on("data", (chunk) => {
        received += chunk.length;
        if (downloadAbortRequested) {
          req.destroy(new Error("下载已取消"));
          return;
        }
        if (received > maxBytes) {
          // Abort mid-stream: a hostile mirror must not fill the disk
          // before the after-the-fact size/hash checks ever run.
          req.destroy(new Error("模型下载超出预期大小，已中止"));
          return;
        }
        if (received - lastSent > 2 * 1024 * 1024) {
          lastSent = received;
          sendToRenderer("voice:model-progress", { received, total });
        }
      });
      res.pipe(file);
      file.on("finish", () => {
        sendToRenderer("voice:model-progress", { received, total });
        resolve();
      });
      file.on("error", reject);
      res.on("error", reject);
    });
    req.on("error", reject);
    // Idle timeout: a silently stalled mirror would otherwise leave
    // "下载中" pinned at 0% forever (no overall cap — large models on
    // slow links legitimately take minutes of steady progress).
    req.setTimeout(30_000, () => {
      req.destroy(new Error("下载超时：网络长时间无响应"));
    });
  });
}

ipcMain.handle("voice:download-cancel", (event) => {
  if (!isMainSender(event)) return false;
  downloadAbortRequested = true;
  return true;
});

ipcMain.handle("voice:download-model", async (event) => {
  if (!isMainSender(event)) return null;
  downloadAbortRequested = false;
  if (senseVoiceReady()) {
    return { exists: true, modelPath: senseVoicePaths().model };
  }
  const origins = ["https://hf-mirror.com", "https://huggingface.co"];
  for (const asset of SENSEVOICE_ASSETS) {
    const dest = senseVoiceAssetDest(asset);
    if (existsSync(dest) && statSync(dest).size === asset.bytes) continue;
    mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp`;
    let lastErr = null;
    for (const origin of origins) {
      try {
        await downloadToFile(`${origin}/${asset.repoPath}`, tmp, 0, asset.bytes + 1024 * 1024);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (String(e?.message ?? "").includes("已取消")) break;
      }
    }
    const cleanup = () => {
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    };
    if (lastErr) {
      cleanup();
      throw lastErr;
    }
    const size = statSync(tmp).size;
    if (size !== asset.bytes) {
      cleanup();
      throw new Error(`模型文件 ${asset.name} 下载不完整（${size} bytes），请重试`);
    }
    const hash = crypto.createHash("sha256").update(readFileSync(tmp)).digest("hex");
    if (hash !== asset.sha256) {
      cleanup();
      throw new Error(`模型文件 ${asset.name} 校验失败，请重试`);
    }
    renameSync(tmp, dest);
  }
  return { exists: false, modelPath: senseVoicePaths().model };
});

/* Shortcut self-heal: electron-builder's NSIS shortcut creation (and
 * our custom .nsh macro) proved unreliable for silent upgrades — the
 * .lnk keeps vanishing on reinstall. The app guarantees its own
 * desktop + start-menu shortcuts exist on every packaged launch. */
function ensureAppShortcuts() {
  if (!app.isPackaged) return;
  const exe = process.execPath;
  const startMenuDir = path.join(
    app.getPath("appData"),
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
  );
  const targets = [
    path.join(app.getPath("desktop"), "Witness.lnk"),
    path.join(startMenuDir, "Witness.lnk"),
  ];
  for (const lnk of targets) {
    try {
      if (!existsSync(lnk)) {
        mkdirSync(path.dirname(lnk), { recursive: true });
        shell.writeShortcutLink(lnk, "create", {
          target: exe,
          workingDirectory: path.dirname(exe),
          icon: exe,
          description: "Witness",
        });
      }
    } catch {
      /* best effort — a missing shortcut must never block startup */
    }
  }
}

// Single instance: a second launch (taskbar icon double-click, stale
// shortcut) must focus the existing window instead of spawning a
// second server + window pair fighting over the same session store.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    // A shortcut click while the app runs must ALWAYS surface a
    // window: focus the main window, or recreate it if it was closed
    // (the previous no-op here left an invisible app unrecoverable).
    if (screenshotWin && !screenshotWin.isDestroyed() && screenshotWin.isVisible()) {
      screenshotWin.hide();
    }
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } else {
      createWindow();
    }
  });
  app.whenReady().then(() => {
    // Audit M2: network-layer private-range fence for the embedded browser.
    installBrowserNetworkGuard();
    // Reap pasted-attachment files older than 30 days (they were
    // previously kept forever in userData/attachments).
    try {
      const attDir = path.join(app.getPath("userData"), "attachments");
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      for (const name of readdirSync(attDir)) {
        const p = path.join(attDir, name);
        try {
          if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
        } catch {
          /* raced deletion — fine */
        }
      }
    } catch {
      /* no attachments dir yet */
    }
    // Same TTL for model-captured browser screenshots (written by
    // browserScreenshot into userData/workspace/screenshots).
    try {
      const shotDir = path.join(app.getPath("userData"), "workspace", "screenshots");
      const shotCutoff = Date.now() - 30 * 24 * 3600 * 1000;
      for (const name of readdirSync(shotDir)) {
        if (!name.startsWith("browser-")) continue;
        const p = path.join(shotDir, name);
        try {
          if (statSync(p).mtimeMs < shotCutoff) unlinkSync(p);
        } catch {
          /* raced deletion — fine */
        }
      }
    } catch {
      /* no screenshots dir yet */
    }
    // Remove the default application menu entirely so only our titlebar shows.
    Menu.setApplicationMenu(null);
    ensureAppShortcuts();
    createWindow();
    startHarnessServer();
    app.on("activate", () => {
      if (!win || win.isDestroyed()) createWindow();
    });
  });
}

// A closed stdout/stderr pipe must not crash the app (Windows shells do this).
process.on("EPIPE", () => {});
process.stdout?.on?.("error", () => {});
process.stderr?.on?.("error", () => {});

/** Native directory picker for workspace switching (TopBar cwd). */
ipcMain.handle("app:pick-directory", async (event) => {
  if (!isMainSender(event)) return null;
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

/** Self-drawn caption buttons (frameless window): window controls for
 *  the renderer's CaptionButtons component. */
ipcMain.handle("window:minimize", (event) => {
  if (!isMainSender(event)) return undefined;
  win?.minimize();
});
ipcMain.handle("window:toggle-maximize", (event) => {
  if (!isMainSender(event)) return false;
  if (!win || win.isDestroyed()) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
ipcMain.handle("window:close", (event) => {
  if (!isMainSender(event)) return undefined;
  win?.close();
});
ipcMain.handle("window:is-maximized", (event) =>
  isMainSender(event) ? (win?.isMaximized() ?? false) : false,
);

/** Open a local file with the OS default application (preview panel).
 *  Executables are refused: paths can originate in model output, and
 *  one click must never become code execution. */
const EXECUTABLE_EXTS =
  /\.(exe|bat|cmd|ps1|psm1|msi|msp|scr|com|vbs|vbe|js|jse|wsf|wsc|wsh|lnk|hta|jar|msc|reg|url|cpl|ins|isp|gadget|application|xbap|sh|bash|zsh|py|pl|rb|php|dll|sys|drv|ocx|inf|scf|sct|pif|lib|mde|nsh|rgs|u3p|xnk)$/i;
ipcMain.handle("app:open-path", async (event, target) => {
  if (!isMainSender(event)) return "unauthorized";
  if (typeof target !== "string" || !target.trim()) return "invalid path";
  // Win32 strips trailing dots/spaces when resolving, so test the
  // normalized form ("evil.exe " must not slip past the $ anchor).
  const normalized = target.trim().replace(/[. ]+$/, "");
  if (EXECUTABLE_EXTS.test(normalized)) return "refused: executable files cannot be opened from preview";
  // Credential stores and UNC shares are never legitimate preview
  // targets (a model-emitted path must not become "open ~/.ssh/…"
  // or a network-share launchpad on one click).
  const lower = normalized.toLowerCase();
  if (
    normalized.startsWith("\\\\") ||
    /(^|[\\/])\.(ssh|aws|gnupg|azure|kube)([\\/]|$)/.test(lower)
  ) {
    return "refused: credential and network-share paths cannot be opened from preview";
  }
  return shell.openPath(normalized);
});

/** Buffered server stderr lines (startup diagnostics) for the renderer to pull. */
ipcMain.handle("app:server-stderr", (event) =>
  isMainSender(event) ? serverStderrBuffer : [],
);

/** Local (no-login) user info for the sidebar identity row. */
ipcMain.handle("app:user-info", (event) => {
  if (!isMainSender(event)) return null;
  try {
    return { username: os.userInfo().username };
  } catch {
    return null;
  }
});

/* Token bucket for server:send: legit renderer traffic is prompts,
 * RPCs and keystrokes (tens/sec worst case); a runaway loop in the
 * renderer must not be able to flood the server's stdin unbounded. */
let serverSendTokens = 300;
let serverSendLastRefill = Date.now();
function serverSendAllowed() {
  const now = Date.now();
  const refill = ((now - serverSendLastRefill) / 1000) * 50;
  if (refill > 0) {
    serverSendTokens = Math.min(300, serverSendTokens + refill);
    serverSendLastRefill = now;
  }
  if (serverSendTokens < 1) return false;
  serverSendTokens -= 1;
  return true;
}

ipcMain.on("server:send", (event, line) => {
  if (!isMainSender(event)) return;
  if (typeof line !== "string" || line.length > 10 * 1024 * 1024) return;
  if (!serverSendAllowed()) return;
  if (!server || !server.stdin || server.killed || server.stdin.destroyed) return;
  try {
    server.stdin.write(line.endsWith("\n") ? line : line + "\n");
  } catch {
    /* server went away mid-write */
  }
});

/** Close-to-tray preference (mirrored from renderer prefs). */
ipcMain.on("app:set-close-to-tray", (event, enabled) => {
  if (!isMainSender(event)) return;
  closeToTray = enabled === true;
});

/** Explicit quit (tray menu / Settings button). */
ipcMain.handle("app:quit", (event) => {
  if (!isMainSender(event)) return false;
  quitApp();
  return true;
});

app.on("window-all-closed", () => {
  stopHarnessServer();
  if (process.platform !== "darwin") app.quit();
});

// Never leave an orphaned server (or its PTY children) behind when the app
// quits, reloads, or crashes.
app.on("before-quit", () => {
  quitting = true;
  destroyTray();
  stopHarnessServer();
});
app.on("will-quit", stopHarnessServer);
process.on("exit", stopHarnessServer);
