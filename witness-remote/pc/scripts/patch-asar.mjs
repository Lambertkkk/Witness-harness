import { createPackage, extractAll, extractFile } from "@electron/asar";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const installDir =
  process.env.WITNESS_INSTALL_DIR ||
  join(process.env.LOCALAPPDATA || "", "Programs", "Witness");
const resources = join(installDir, "resources");
const originalAsar = join(resources, "app.asar");
const bridgeDist = join(root, "dist", "remote-bridge.cjs");
const buildDir = join(root, "build");
const extractDir = join(buildDir, "asar-extracted");
const stagedAsar = join(buildDir, "app.asar.patched");
const baselineAsar = join(buildDir, "original-app.asar");
const install = process.argv.includes("--install");

if (!existsSync(originalAsar)) throw new Error(`Witness app.asar not found: ${originalAsar}`);
if (!existsSync(bridgeDist)) throw new Error("Run npm run build first.");

mkdirSync(buildDir, { recursive: true });
let installedIsPatched = false;
try {
  installedIsPatched = extractFile(originalAsar, "electron/main.cjs").toString("utf8").includes("startRemoteBridge();");
} catch {
  installedIsPatched = false;
}
if (!existsSync(baselineAsar)) {
  let cleanSource = originalAsar;
  if (installedIsPatched) {
    const backups = readdirSync(resources)
      .filter((name) => name.startsWith("app.asar.witness-remote-backup-"))
      .sort()
      .reverse();
    if (!backups.length) throw new Error("Installed ASAR is patched but no clean backup was found.");
    cleanSource = join(resources, backups[0]);
    if (extractFile(cleanSource, "electron/main.cjs").toString("utf8").includes("startRemoteBridge();")) {
      throw new Error("Latest backup is also patched; cannot recover a clean baseline.");
    }
  }
  copyFileSync(cleanSource, baselineAsar);
  console.log(`Saved clean Witness ASAR baseline: ${baselineAsar}`);
}
rmSync(extractDir, { recursive: true, force: true });
extractAll(baselineAsar, extractDir);

const mainPath = join(extractDir, "electron", "main.cjs");
const originalMain = readFileSync(mainPath, "utf8");

function replaceOnce(text, search, replacement, label) {
  const at = text.indexOf(search);
  if (at < 0) throw new Error(`Patch anchor missing (${label}); this Witness version is not compatible.`);
  if (text.indexOf(search, at + search.length) >= 0) {
    throw new Error(`Patch anchor is ambiguous (${label}).`);
  }
  return text.slice(0, at) + replacement + text.slice(at + search.length);
}

// Renderer UI lives in its own script so it can be reviewed and tested without
// reading through a serialized template literal inside the patched main bundle.
const remotePanelExpr = readFileSync(join(here, "remote-settings-ui.js"), "utf8").trim();

let main = originalMain;

main = replaceOnce(
  main,
  'let server = null;\nlet serverLineBuf = "";',
  'let server = null;\nlet remoteBridge = null;\nlet serverLineBuf = "";',
  "remote bridge declaration",
);

// This function is serialised into the renderer. It only reads the user's
// current Witness selection. The decrypted API key never leaves the local
// Electron process: main passes it straight to its own server via stdin.
function readDesktopSelectionInRenderer() {
  try {
    const prefs = JSON.parse(localStorage.getItem("witness:prefs") || "{}");
    const provider = typeof prefs.providerId === "string" ? prefs.providerId : "";
    let apiKey = provider ? (localStorage.getItem("witness:api-key:" + provider) || "") : "";
    if (apiKey.startsWith("enc:v1:")) {
      apiKey = window.witness && window.witness.decryptSecretSync
        ? (window.witness.decryptSecretSync(apiKey.slice(7)) || "")
        : "";
    }
    const owner = prefs.providerBaseURLOwner;
    const savedBase = typeof prefs.providerBaseURL === "string" && prefs.providerBaseURL && owner === provider
      ? prefs.providerBaseURL
      : (provider ? (localStorage.getItem("witness:base-url:" + provider) || "") : "");
    return {
      model: typeof prefs.modelId === "string" ? prefs.modelId : "",
      provider,
      apiKey: typeof apiKey === "string" ? apiKey : "",
      baseURL: typeof savedBase === "string" ? savedBase : "",
      reasoningEffort: typeof prefs.reasoningId === "string" ? prefs.reasoningId : "",
      mode: prefs.modeId === "expert" ? "expert" : "minimal",
      sandbox: prefs.sandboxMode === "workspace" || prefs.sandboxMode === "trusted" || prefs.sandboxMode === "off"
        ? prefs.sandboxMode
        : (prefs.permissionId === "full" ? "off" : "trusted"),
      permission: typeof prefs.permissionId === "string" ? prefs.permissionId : "",
    };
  } catch (err) {
    return {};
  }
}

function readModelContextInRenderer() {
  try {
    const parse = (name) => {
      try {
        const raw = localStorage.getItem(name);
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    };
    const prefs = parse("witness:prefs") || {};
    const applied = parse("witness:configured-providers");
    const customModels = parse("witness:custom-models:v1");
    const pluginProviders = parse("witness:plugin-providers:v1");
    const hasKeys = {};
    for (const provider of ["deepseek", "longcat", "opencode-go", "openai", "openrouter", "siliconflow", "ollama"]) {
      let usable = false;
      const stored = localStorage.getItem("witness:api-key:" + provider) || "";
      if (stored) {
        if (stored.startsWith("enc:v1:")) {
          try {
            const plain = window.witness && window.witness.decryptSecretSync
              ? window.witness.decryptSecretSync(stored.slice(7))
              : "";
            usable = typeof plain === "string" && plain.length > 0;
          } catch (err) {
            usable = false;
          }
        } else {
          usable = true;
        }
      }
      hasKeys[provider] = usable;
    }
    return {
      prefs: {
        modelId: typeof prefs.modelId === "string" ? prefs.modelId : "",
        providerId: typeof prefs.providerId === "string" ? prefs.providerId : "",
      },
      appliedProviders: Array.isArray(applied) ? applied.filter((id) => typeof id === "string") : [],
      customModels: customModels && typeof customModels === "object" && !Array.isArray(customModels)
        ? customModels : {},
      pluginProviders: Array.isArray(pluginProviders) ? pluginProviders : [],
      hasKeys,
    };
  } catch (err) {
    return null;
  }
}

async function applyModelSelectionInRenderer(selection) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const visible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const all = (selector) => Array.from(document.querySelectorAll(selector)).filter(visible);
  const readPrefs = () => {
    try {
      return JSON.parse(localStorage.getItem("witness:prefs") || "{}");
    } catch (err) {
      return {};
    }
  };
  const before = readPrefs();
  if (before.providerId === selection.provider && before.modelId === selection.model) {
    return { ok: true, unchanged: true };
  }
  const trigger = all('button[aria-label="选择模型"]')[0];
  if (!trigger) return { ok: false, error: "model picker trigger not visible" };
  trigger.click();
  let input = null;
  for (let i = 0; i < 30; i++) {
    await sleep(50);
    input = all('input[aria-label="搜索模型"]')[0];
    if (input) break;
  }
  if (!input) {
    try { trigger.click(); } catch (err) { /* ignore */ }
    return { ok: false, error: "model picker did not open" };
  }
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  valueSetter.call(input, selection.label || selection.model);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  let option = null;
  for (let i = 0; i < 24; i++) {
    await sleep(50);
    const buttons = all('button[role="option"]');
    option = buttons.find((btn) => {
      const labelEl = Array.from(btn.querySelectorAll("span")).find(
        (span) => String(span.className).includes("font-medium"));
      const label = labelEl ? labelEl.textContent.trim() : (btn.textContent || "").trim();
      if (label !== selection.label) return false;
      const group = btn.parentElement;
      const heading = group && group.firstElementChild ? group.firstElementChild.textContent.trim() : "";
      return !selection.providerLabel || heading === selection.providerLabel || heading.includes(selection.providerLabel);
    });
    if (option) break;
  }
  if (!option) {
    try { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); } catch (err) { /* ignore */ }
    return { ok: false, error: "model option not visible in picker" };
  }
  option.click();
  for (let i = 0; i < 30; i++) {
    await sleep(50);
    const after = readPrefs();
    if (after.providerId === selection.provider && after.modelId === selection.model) {
      return { ok: true };
    }
  }
  return { ok: false, error: "picker click did not persist selection" };
}

function applyModelPrefsOnlyInRenderer(selection) {
  try {
    const prefs = JSON.parse(localStorage.getItem("witness:prefs") || "{}");
    let plugins = [];
    try {
      const parsed = JSON.parse(localStorage.getItem("witness:plugin-providers:v1") || "[]");
      plugins = Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      plugins = [];
    }
    const plugin = plugins.find((p) => p && p.id === selection.provider);
    const baseURL = (plugin && typeof plugin.baseURL === "string" && plugin.baseURL)
      || localStorage.getItem("witness:base-url:" + selection.provider)
      || "";
    prefs.providerId = selection.provider;
    prefs.modelId = selection.model;
    prefs.providerBaseURL = baseURL;
    prefs.providerBaseURLOwner = selection.provider;
    localStorage.setItem("witness:prefs", JSON.stringify(prefs));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

async function refreshSessionsInRenderer() {
  try {
    const adapter = window.__witnessRemoteAdapter;
    if (!adapter || typeof adapter.emitListedSessions !== "function") return false;
    await adapter.emitListedSessions();
    return true;
  } catch (err) {
    return false;
  }
}

const selectionReaderSource = "(" + readDesktopSelectionInRenderer.toString() + ")()";
const modelContextExpr = "(" + readModelContextInRenderer.toString() + ")()";
const modelSelectApplierSource = applyModelSelectionInRenderer.toString();
const modelPrefsApplierSource = applyModelPrefsOnlyInRenderer.toString();
const refreshSessionsExpr = "(" + refreshSessionsInRenderer.toString() + ")()";
const getDesktopSelectionSource = [
  "async function getDesktopSelection() {",
  "  try {",
  "    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return {};",
  "    const raw = await win.webContents.executeJavaScript(" + JSON.stringify(selectionReaderSource) + ", true);",
  "    if (!raw || typeof raw !== 'object') return {};",
  "    const out = {};",
  "    for (const key of ['model', 'provider', 'apiKey', 'baseURL', 'reasoningEffort', 'mode', 'sandbox', 'permission']) {",
  "      if (typeof raw[key] === 'string' && raw[key]) out[key] = raw[key];",
  "    }",
  "    return out;",
  "  } catch (err) {",
  "    safeWrite(process.stderr, '[witness-remote] selection read failed: ' + String(err && err.message ? err.message : err) + '\\n');",
  "    return {};",
  "  }",
  "}",
  "",
  "",
].join("\n");

const getDesktopModelFunctionsSource = [
  "const MODEL_CONTEXT_EXPR = " + JSON.stringify(modelContextExpr) + ";",
  "const MODEL_SELECT_APPLIER_FN = " + JSON.stringify(modelSelectApplierSource) + ";",
  "const MODEL_PREFS_APPLIER_FN = " + JSON.stringify(modelPrefsApplierSource) + ";",
  "const REFRESH_SESSIONS_EXPR = " + JSON.stringify(refreshSessionsExpr) + ";",
  "async function getDesktopModelContext() {",
  "  try {",
  "    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return null;",
  "    const raw = await win.webContents.executeJavaScript(MODEL_CONTEXT_EXPR, true);",
  "    return raw && typeof raw === 'object' ? raw : null;",
  "  } catch (err) {",
  "    safeWrite(process.stderr, '[witness-remote] model context failed: ' + String(err && err.message ? err.message : err) + '\\n');",
  "    return null;",
  "  }",
  "}",
  "async function applyDesktopModelSelection(selection) {",
  "  try {",
  "    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {",
  "      return { ok: false, error: 'Witness 窗口不可用' };",
  "    }",
  "    let picked = null;",
  "    try {",
  "      picked = await win.webContents.executeJavaScript('(' + MODEL_SELECT_APPLIER_FN + ')(' + JSON.stringify(selection) + ')', true);",
  "    } catch (err) {",
  "      picked = { ok: false, error: String(err && err.message ? err.message : err) };",
  "    }",
  "    if (picked && picked.ok === true) return picked;",
  "    // Fallback: write the same preferences the picker writes, then reload the",
  "    // renderer so its visible picker and in-memory store pick up the change.",
  "    let fallback = null;",
  "    try {",
  "      fallback = await win.webContents.executeJavaScript('(' + MODEL_PREFS_APPLIER_FN + ')(' + JSON.stringify(selection) + ')', true);",
  "    } catch (err) {",
  "      fallback = { ok: false, error: String(err && err.message ? err.message : err) };",
  "    }",
  "    if (fallback && fallback.ok === true) {",
  "      const why = picked && picked.error ? String(picked.error) : 'picker unavailable';",
  "      safeWrite(process.stderr, '[witness-remote] model picker fallback (' + why + '); reloading renderer\\n');",
  "      setTimeout(() => {",
  "        try {",
  "          if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) win.webContents.reload();",
  "        } catch { /* ignore */ }",
  "      }, 150);",
  "      return { ok: true, reloaded: true };",
  "    }",
  "    return { ok: false, error: (fallback && fallback.error) || (picked && picked.error) || '无法更新 Witness 模型设置' };",
  "  } catch (err) {",
  "    return { ok: false, error: String(err && err.message ? err.message : err) };",
  "  }",
  "}",
  "async function refreshDesktopSessions() {",
  "  try {",
  "    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return false;",
  "    return (await win.webContents.executeJavaScript(REFRESH_SESSIONS_EXPR, true)) === true;",
  "  } catch {",
  "    return false;",
  "  }",
  "}",
  "",
  "",
].join("\n");

const startFunction = [
  getDesktopSelectionSource,
  getDesktopModelFunctionsSource,
  "const REMOTE_PANEL_EXPR = " + JSON.stringify(remotePanelExpr) + ";",
  "function installRemoteSettingsPanel(webContents) {",
  "  try {",
  "    webContents.executeJavaScript(REMOTE_PANEL_EXPR, true).catch(() => {});",
  "  } catch { /* renderer may be reloading */ }",
  "}",
  "function witnessRemoteTailscale(args, timeoutMs) {",
  "  try {",
  "    const { spawnSync } = require('node:child_process');",
  "    const fs = require('node:fs');",
  "    const envExe = process.env.WITNESS_TAILSCALE_EXE;",
  "    const candidates = [envExe, 'C:\\\\Program Files\\\\Tailscale\\\\tailscale.exe', 'C:\\\\Program Files (x86)\\\\Tailscale\\\\tailscale.exe'].filter(Boolean);",
  "    const exe = candidates.find((candidate) => fs.existsSync(candidate)) || 'tailscale';",
  "    const result = spawnSync(exe, args, { encoding: 'utf8', timeout: timeoutMs || 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });",
  "    return { ok: !result.error && result.status === 0, stdout: String(result.stdout || '').trim(), stderr: String(result.stderr || (result.error && result.error.message) || '').trim() };",
  "  } catch (err) {",
  "    return { ok: false, stdout: '', stderr: String(err && err.message ? err.message : err) };",
  "  }",
  "}",
  "function witnessRemoteEnsureFunnel(port) {",
  "  if (!port) return false;",
  "  const result = witnessRemoteTailscale(['funnel', '--bg', '--yes', String(port)], 10000);",
  "  if (!result.ok) safeWrite(process.stderr, '[witness-remote] tailscale funnel refresh failed: ' + (result.stderr || result.stdout || 'unknown error') + '\\n');",
  "  return result.ok;",
  "}",
  "function witnessRemoteClearFunnel() {",
  "  const result = witnessRemoteTailscale(['funnel', 'reset'], 8000);",
  "  if (!result.ok) safeWrite(process.stderr, '[witness-remote] tailscale funnel cleanup failed: ' + (result.stderr || result.stdout || 'unknown error') + '\\n');",
  "  return result.ok;",
  "}",
  "const REMOTE_ADMIN_ROUTES = {",
  "  GET: new Set(['/admin/status']),",
  "  POST: new Set(['/admin/pair/new', '/admin/pair/cancel', '/admin/devices/revoke', '/admin/config', '/admin/power']),",
  "};",
  'ipcMain.handle("remote:admin", async (event, method, pathname, body) => {',
  "  if (!isMainSender(event)) return { ok: false, error: 'unauthorized sender' };",
  "  if (!remoteBridge) return { ok: false, error: '远程桥接尚未启动' };",
  "  const verb = String(method || '').toUpperCase();",
  "  const route = String(pathname || '');",
  "  const allowed = REMOTE_ADMIN_ROUTES[verb];",
  "  if (!allowed || !allowed.has(route)) return { ok: false, error: '管理接口不存在' };",
  "  return remoteBridge.adminFetch(verb, route, body);",
  "});",
  "function startRemoteBridge() {",
  '  if (remoteBridge || process.env.WITNESS_REMOTE_DISABLE === "1") return;',
  "  try {",
  '    const mod = require("./remote-bridge.cjs");',
  "    remoteBridge = mod.createRemoteBridge({",
  '      userDataDir: app.getPath("userData"),',
  "      isServerAvailable: () => !!(server && server.stdin && !server.killed && !server.stdin.destroyed),",
  "      sendToServer: (line) => {",
  "        if (!server || !server.stdin || server.killed || server.stdin.destroyed) return false;",
  '        server.stdin.write(line.endsWith("\\n") ? line : line + "\\n");',
  "        return true;",
  "      },",
  "      getSelection: () => getDesktopSelection(),",
  "      getModelContext: () => getDesktopModelContext(),",
  "      applyModelSelection: (selection) => applyDesktopModelSelection(selection),",
  "      refreshDesktopSessions: () => refreshDesktopSessions(),",
  "      ensureFunnel: (port) => witnessRemoteEnsureFunnel(port),",
  "      clearFunnel: () => witnessRemoteClearFunnel(),",
  "      sendToRenderer: (event) => {",
  "        try {",
  "          sendToRenderer('server:message', JSON.stringify(event));",
  "        } catch { /* renderer may be reloading */ }",
  "      },",
  '      log: (message) => safeWrite(process.stderr, "[witness-remote] " + message + "\\n"),',
  "    });",
  "    remoteBridge.start().catch((err) => {",
  '      safeWrite(process.stderr, "[witness-remote] start failed: " + String(err && err.message ? err.message : err) + "\\n");',
  "    });",
  "  } catch (err) {",
  '    safeWrite(process.stderr, "[witness-remote] init failed: " + String(err && err.stack ? err.stack : err) + "\\n");',
  "  }",
  "}",
  "",
  "",
].join("\n");

main = replaceOnce(
  main,
  '  win.webContents.setWindowOpenHandler(({ url }) => {',
  '  if (createdWindow && createdWindow.webContents) {\n    createdWindow.webContents.on("did-finish-load", () => installRemoteSettingsPanel(createdWindow.webContents));\n  }\n  win.webContents.setWindowOpenHandler(({ url }) => {',
  "remote settings UI hook",
);

main = replaceOnce(
  main,
  "// Bounded auto-restart: if the server dies (crash, bad build), respawn it a",
  startFunction + "// Bounded auto-restart: if the server dies (crash, bad build), respawn it a",
  "startRemoteBridge function",
);

main = replaceOnce(
  main,
  "  const pushServerStderr = (line) => {",
  "  if (remoteBridge) remoteBridge.onServerReset();\n  const pushServerStderr = (line) => {",
  "server startup reset",
);

main = replaceOnce(
  main,
  '        if (!line) continue;\n        sendToRenderer("server:message", line);',
  [
    "        if (!line) continue;",
    "        if (remoteBridge) {",
    "          try {",
    "            if (remoteBridge.handleServerLine(line)) continue;",
    "          } catch (err) {",
    '            safeWrite(process.stderr, "[witness-remote] server line error: " + String(err && err.message ? err.message : err) + "\\n");',
    "          }",
    "        }",
    '        sendToRenderer("server:message", line);',
  ].join("\n"),
  "server stdout interception",
);

main = replaceOnce(
  main,
  '    if (server === child) server = null;\n    pushServerStderr(`server exited code=${code}`);',
  '    if (server === child) server = null;\n    if (remoteBridge) remoteBridge.onServerReset();\n    pushServerStderr(`server exited code=${code}`);',
  "server exit reset",
);

main = replaceOnce(
  main,
  '  if (!server || !server.stdin || server.killed || server.stdin.destroyed) return;\n  try {\n    server.stdin.write(line.endsWith("\\n") ? line : line + "\\n");',
  [
    "  if (!server || !server.stdin || server.killed || server.stdin.destroyed) return;",
    "  if (remoteBridge) {",
    "    try {",
    "      remoteBridge.observeClientLine(line);",
    "    } catch {",
    "      /* observing desktop approvals must never break typing into the server */",
    "    }",
    "  }",
    "  try {",
    '    server.stdin.write(line.endsWith("\\n") ? line : line + "\\n");',
  ].join("\n"),
  "desktop -> server observer",
);

main = replaceOnce(
  main,
  '    createWindow();\n    startHarnessServer();\n    app.on("activate", () => {',
  '    createWindow();\n    startHarnessServer();\n    startRemoteBridge();\n    app.on("activate", () => {',
  "startup hook",
);

main = replaceOnce(
  main,
  'app.on("before-quit", () => {\n  quitting = true;\n  destroyTray();\n  stopHarnessServer();\n});',
  [
    'app.on("before-quit", () => {',
    "  quitting = true;",
    "  destroyTray();",
    "  if (remoteBridge) {",
    "    try {",
    "      remoteBridge.stop();",
    "    } catch {",
    "      /* bridge shutdown must not block app quit */",
    "    }",
    "  }",
    "  stopHarnessServer();",
    "});",
  ].join("\n"),
  "shutdown hook",
);

// Expose the live RealAdapter instance to the main-process bridge so phone
// actions (archive/new/rename) can refresh the desktop sidebar through its
// own emitListedSessions() path without reloading the window.
let rendererPatched = false;
const assetsDir = join(extractDir, "dist", "assets");
if (existsSync(assetsDir)) {
  for (const name of readdirSync(assetsDir).filter((entry) => entry.endsWith(".js"))) {
    const assetPath = join(assetsDir, name);
    const source = readFileSync(assetPath, "utf8");
    const marker = 'kind="real";emit=null;';
    if (!source.includes(marker)) continue;
    if (source.split(marker).length !== 2) {
      throw new Error(`Renderer adapter marker is ambiguous in ${name}`);
    }
    writeFileSync(
      assetPath,
      source.replace(marker, 'kind="real";__witnessRemoteExpose=(window.__witnessRemoteAdapter=this);emit=null;'),
      "utf8",
    );
    rendererPatched = true;
    break;
  }
}
if (!rendererPatched) {
  console.warn("WARNING: renderer adapter hook was not found; desktop sidebar refresh will be unavailable.");
}

const preloadPath = join(extractDir, "electron", "preload.cjs");
const originalPreload = readFileSync(preloadPath, "utf8");
const preload = replaceOnce(
  originalPreload,
  "  userInfo: () => ipcRenderer.invoke(\"app:user-info\"),",
  [
    "  /** Witness Remote Settings panel: loopback-only admin bridge. */",
    "  remoteAdmin: (method, pathname, body) => ipcRenderer.invoke(\"remote:admin\", method, pathname, body),",
    "  userInfo: () => ipcRenderer.invoke(\"app:user-info\"),",
  ].join("\n"),
  "preload remoteAdmin bridge",
);
writeFileSync(preloadPath, preload, "utf8");

writeFileSync(mainPath, main, "utf8");
copyFileSync(bridgeDist, join(extractDir, "electron", "remote-bridge.cjs"));
rmSync(stagedAsar, { force: true });
await createPackage(extractDir, stagedAsar);
writeFileSync(
  join(buildDir, "patch-info.json"),
  JSON.stringify(
    {
      builtAt: new Date().toISOString(),
      installDir,
      originalAsar,
      stagedAsar,
      originalMainBytes: Buffer.byteLength(originalMain),
      patchedMainBytes: Buffer.byteLength(main),
      bridgeBytes: readFileSync(bridgeDist).length,
      remoteUiBytes: Buffer.byteLength(remotePanelExpr),
      rendererPatched,
      preloadPatched: true,
    },
    null,
    2,
  ),
);
console.log(`Patched ASAR staged: ${stagedAsar}`);

if (install) {
  const tasklist = spawnSync("tasklist", ["/FI", "IMAGENAME eq Witness.exe", "/NH"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (/Witness\.exe/i.test(tasklist.stdout || "")) {
    throw new Error("Witness.exe is still running. Quit Witness completely (including its tray icon), then rerun --install.");
  }
  let backup = baselineAsar;
  if (!installedIsPatched) {
    const stamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    backup = join(resources, `app.asar.witness-remote-backup-${stamp}`);
    copyFileSync(originalAsar, backup);
  }
  const next = join(resources, `app.asar.remote-next-${process.pid}`);
  copyFileSync(stagedAsar, next);
  renameSync(originalAsar, join(resources, `app.asar.remote-prev-${process.pid}`));
  try {
    renameSync(next, originalAsar);
  } catch (err) {
    renameSync(join(resources, `app.asar.remote-prev-${process.pid}`), originalAsar);
    throw err;
  }
  rmSync(join(resources, `app.asar.remote-prev-${process.pid}`), { force: true });
  writeFileSync(
    join(buildDir, "last-install.json"),
    JSON.stringify({ installedAt: new Date().toISOString(), backup, target: originalAsar }, null, 2),
  );
  console.log(`Installed to ${originalAsar}`);
  console.log(`Original backup: ${backup}`);
}
