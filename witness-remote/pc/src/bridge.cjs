"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { createInterface } = require("node:readline");
const QRCode = require("qrcode");
const os = require("node:os");
const path = require("node:path");

const VERSION = "1.0.0";
const CONFIG_NAME = "remote-access.json";
const AUDIT_NAME = "remote-audit.jsonl";
const MAX_BODY = 512 * 1024;
const MAX_PROMPT_CHARS = 100_000;
const PAIR_TTL_MS = 5 * 60 * 1000;
const APPROVAL_TTL_MS = 5 * 60 * 1000;
const DECISIONS = new Set(["accept", "decline", "accept_session", "cancel"]);
const MOBILE_DECISIONS = new Set(["accept", "decline"]);
const RPC_PREFIX = "remote-rpc-";
const MAX_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_UPLOAD_LIMITS = {
  maxFiles: 200,
  maxTotalBytes: 200 * 1024 * 1024,
  maxPerMinute: 12,
};
const UPLOAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SSE_PER_DEVICE = 3;
const MAX_SSE_TOTAL = 24;
const ADMIN_ROUTES = new Map([
  ["GET", new Set(["/admin/status"])],
  [
    "POST",
    new Set([
      "/admin/pair/new",
      "/admin/pair/cancel",
      "/admin/devices/revoke",
      "/admin/config",
      "/admin/power",
    ]),
  ],
]);
const IMAGE_EXTENSIONS = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};
const DESKTOP_LIST_METHODS = new Set([
  "session/new",
  "witness/sessions/archive",
  "witness/sessions/rename",
  "witness/sessions/fork",
]);
const BUILTIN_PROVIDERS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    models: [
      { id: "deepseek-flash", label: "deepseek-v4.1-flash", hint: "快速" },
      { id: "deepseek-v4-pro", label: "deepseek-v4-pro", hint: "更强推理" },
      { id: "deepseek-reasoner", label: "deepseek-reasoner", hint: "思考模式" },
      { id: "deepseek-chat", label: "deepseek-chat", hint: "V3.2 非思考" },
    ],
  },
  { id: "longcat", label: "LongCat (龙猫)", keyEnv: "LONGCAT_API_KEY", models: [{ id: "LongCat-2.5", label: "LongCat-2.5", hint: "长上下文" }] },
  {
    id: "opencode-go",
    label: "OpenCode Go",
    keyEnv: "OPENCODE_API_KEY",
    models: [
      { id: "deepseek-v4.1-flash", label: "deepseek-v4.1-flash", hint: "默认 · 多模态" },
      { id: "deepseek-v4-pro", label: "deepseek-v4-pro", hint: "更强推理" },
      { id: "kimi-k3.1-pro", label: "kimi-k3.1-pro", hint: "多模态" },
      { id: "kimi-k3", label: "kimi-k3", hint: "多模态" },
      { id: "glm-5.4", label: "glm-5.4", hint: "多模态" },
      { id: "glm-5.3-flash", label: "glm-5.3-flash", hint: "快速 · 多模态" },
      { id: "qwen3.8-max", label: "qwen3.8-max", hint: "多模态" },
      { id: "minimax-m4", label: "minimax-m4", hint: "多模态" },
      { id: "longcat-2.5", label: "longcat-2.5", hint: "多模态" },
      { id: "step-5", label: "step-5", hint: "多模态" },
      { id: "mimo-v2.6-pro", label: "mimo-v2.6-pro", hint: "多模态" },
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    models: [
      { id: "gpt-5", label: "gpt-5", hint: "旗舰" },
      { id: "gpt-5-mini", label: "gpt-5-mini", hint: "均衡" },
      { id: "gpt-4.1", label: "gpt-4.1", hint: "稳定" },
      { id: "gpt-4.1-mini", label: "gpt-4.1-mini", hint: "快速" },
    ],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    models: [
      { id: "anthropic/claude-sonnet-4.5", label: "anthropic/claude-sonnet-4.5", hint: "Claude" },
      { id: "google/gemini-2.5-pro", label: "google/gemini-2.5-pro", hint: "Gemini" },
      { id: "openai/gpt-5-mini", label: "openai/gpt-5-mini", hint: "GPT-5 Mini" },
      { id: "deepseek/deepseek-chat-v3.1", label: "deepseek/deepseek-chat-v3.1", hint: "DeepSeek" },
    ],
  },
  {
    id: "siliconflow",
    label: "SiliconFlow (硅基流动)",
    keyEnv: "SILICONFLOW_API_KEY",
    models: [
      { id: "Qwen/Qwen2.5-Coder-32B-Instruct", label: "Qwen/Qwen2.5-Coder-32B-Instruct", hint: "代码" },
      { id: "Qwen/Qwen3-Coder-480B-A22B-Instruct", label: "Qwen/Qwen3-Coder-480B-A22B-Instruct", hint: "代码旗舰" },
      { id: "deepseek-ai/DeepSeek-V3", label: "deepseek-ai/DeepSeek-V3", hint: "DeepSeek V3" },
    ],
  },
  {
    id: "ollama",
    label: "Ollama (本地模型)",
    keyEnv: "OLLAMA_API_KEY",
    models: [
      { id: "qwen2.5-coder:14b", label: "qwen2.5-coder:14b", hint: "本地代码" },
      { id: "qwen3-coder:30b", label: "qwen3-coder:30b", hint: "本地代码" },
      { id: "deepseek-r1:14b", label: "deepseek-r1:14b", hint: "本地推理" },
    ],
  },
  { id: "custom", label: "自定义兼容接口", keyEnv: "HARNESS_API_KEY", models: [] },
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function defaultConfig() {
  return {
    version: 1,
    // Opt-in: a fresh install keeps the public listener closed until the user
    // explicitly enables remote access.
    enabled: false,
    publicPort: 43821,
    adminPort: 43822,
    publicUrl: "",
    adminToken: randomToken(32),
    devices: [],
    pairing: null,
  };
}

function loadConfig(configPath, ports) {
  let cfg = defaultConfig();
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (parsed && typeof parsed === "object") cfg = { ...cfg, ...parsed };
  } catch {
    /* first run or damaged config */
  }
  if (!Array.isArray(cfg.devices)) cfg.devices = [];
  if (!cfg.adminToken) cfg.adminToken = randomToken(32);
  if (!Number.isInteger(cfg.publicPort) || cfg.publicPort < 0 || cfg.publicPort > 65535) {
    cfg.publicPort = 43821;
  }
  if (!Number.isInteger(cfg.adminPort) || cfg.adminPort < 0 || cfg.adminPort > 65535) {
    cfg.adminPort = 43822;
  }
  if (ports && ports.publicPort !== undefined) cfg.publicPort = ports.publicPort;
  if (ports && ports.adminPort !== undefined) cfg.adminPort = ports.adminPort;
  return cfg;
}

function writeJson(res, status, payload) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* client vanished */
    }
    return;
  }
  const data = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(data);
}

function readJson(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "请求过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size === 0) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          return reject(new HttpError(400, "JSON 必须是对象"));
        }
        resolve(value);
      } catch {
        reject(new HttpError(400, "JSON 格式错误"));
      }
    });
    req.on("error", reject);
  });
}

function readBinary(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, "附件过大"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks, size));
    });
    req.on("error", (err) => {
      if (!failed) reject(err);
    });
  });
}

function safeUploadName(raw, fallback) {
  const base = path.basename(String(raw || "").replace(/\\/g, "/"));
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function requireString(value, name, maxLength) {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, `${name} 不能为空`);
  }
  const text = value.trim();
  if (text.length > maxLength) throw new HttpError(400, `${name} 过长`);
  return text;
}

function isValidSessionId(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,159}$/.test(value) &&
    !value.includes("..")
  );
}

function requireSessionId(value) {
  if (!isValidSessionId(value)) {
    throw new HttpError(400, "sessionId 无效");
  }
  return value;
}

function publicDevice(device) {
  return {
    id: device.id,
    name: device.name,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt || null,
  };
}

/**
 * Bridge embedded into Witness' Electron main process.
 *
 * It never touches model provider keys. It forwards a deliberately small set
 * of existing ACP-shaped JSON-RPC operations to the same child process that
 * serves the desktop window, so both clients observe one live session.
 */
function createRemoteBridge(options = {}) {
  if (typeof options.sendToServer !== "function") {
    throw new Error("sendToServer callback is required");
  }
  const userDataDir = options.userDataDir;
  if (!userDataDir) throw new Error("userDataDir is required");

  fs.mkdirSync(userDataDir, { recursive: true });
  const configPath = path.join(userDataDir, CONFIG_NAME);
  const auditPath = path.join(userDataDir, AUDIT_NAME);
  const config = loadConfig(configPath, options.ports);
  const log = (message) => {
    try {
      options.log?.(message);
    } catch {
      /* logging must not break remote access */
    }
  };

  let publicServer = null;
  let adminServer = null;
  let boundPublicPort = 0;
  let boundAdminPort = 0;
  let publicAccessClosed = false;
  let stopped = false;
  let started = false;
  let rpcSeq = 0;
  let serverReady = false;
  let pairFailures = [];
  let lastSeenPersistAt = 0;
  let uploadChain = Promise.resolve();
  const uploadRates = new Map();
  const uploadLimits = {
    maxFiles:
      Number.isInteger(options.uploadLimits?.maxFiles) && options.uploadLimits.maxFiles > 0
        ? options.uploadLimits.maxFiles
        : DEFAULT_UPLOAD_LIMITS.maxFiles,
    maxTotalBytes:
      Number(options.uploadLimits?.maxTotalBytes) > 0
        ? Number(options.uploadLimits.maxTotalBytes)
        : DEFAULT_UPLOAD_LIMITS.maxTotalBytes,
    maxPerMinute:
      Number.isInteger(options.uploadLimits?.maxPerMinute) && options.uploadLimits.maxPerMinute > 0
        ? options.uploadLimits.maxPerMinute
        : DEFAULT_UPLOAD_LIMITS.maxPerMinute,
  };
  const pending = new Map();
  const pendingApprovals = new Map();
  const sessionHints = new Map();
  const diskMetaCache = new Map();
  const desktopReplays = new Map();
  const desktopListMutations = new Map();
  const uploads = new Map();
  const sseClients = new Set();

  function persist() {
    const temp = `${configPath}.${process.pid}.tmp`;
    const text = JSON.stringify(config, null, 2);
    try {
      fs.writeFileSync(temp, text, { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temp, configPath);
    } catch {
      try {
        fs.unlinkSync(temp);
      } catch {
        /* ignore */
      }
      fs.writeFileSync(configPath, text, { encoding: "utf8", mode: 0o600 });
    }
  }

  function audit(action, fields = {}) {
    try {
      const line = JSON.stringify({
        at: new Date().toISOString(),
        action,
        ...fields,
      });
      fs.appendFileSync(auditPath, line + "\n", { encoding: "utf8", mode: 0o600 });
    } catch {
      /* audit failure must not break the action */
    }
  }

  function serverAvailable() {
    try {
      if (options.isServerAvailable) return options.isServerAvailable() === true;
      return serverReady;
    } catch {
      return false;
    }
  }

  function sendLine(line) {
    if (!serverAvailable()) return false;
    try {
      return options.sendToServer(line) === true;
    } catch {
      return false;
    }
  }

  function errorText(err) {
    if (!err) return "未知错误";
    if (typeof err === "string") return err;
    return typeof err.message === "string" ? err.message : "未知错误";
  }

  function writeSse(client, payload) {
    if (client.closed) return false;
    try {
      client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
      return true;
    } catch {
      closeSse(client);
      return false;
    }
  }

  function broadcast(payload, excludeDeviceId = null) {
    for (const client of [...sseClients]) {
      if (excludeDeviceId && client.deviceId === excludeDeviceId) continue;
      writeSse(client, payload);
    }
  }

  function closeSse(client) {
    if (client.closed) return;
    client.closed = true;
    sseClients.delete(client);
    try {
      client.res.end();
    } catch {
      /* already closed */
    }
  }

  function pruneExpiredApprovals() {
    const cutoff = Date.now() - APPROVAL_TTL_MS - 5_000;
    for (const [id, item] of pendingApprovals) {
      if (item.createdAt < cutoff) pendingApprovals.delete(id);
    }
  }

  function pendingApprovalPayloads(sessionId) {
    pruneExpiredApprovals();
    const out = [];
    for (const item of pendingApprovals.values()) {
      if (sessionId && item.sessionId !== sessionId) continue;
      out.push({
        id: item.id,
        method: "session/request_permission",
        params: {
          sessionId: item.sessionId,
          callId: item.callId,
          name: item.name,
          reason: item.reason,
          ...(item.turnId ? { turnId: item.turnId } : {}),
        },
      });
    }
    return out;
  }

  function notifySessionsChanged(excludeDeviceId, reason) {
    broadcast({
      method: "remote/sessions_changed",
      params: { reason, source: "bridge", at: Date.now() },
    }, excludeDeviceId);
  }

  async function refreshDesktopSessions() {
    if (typeof options.refreshDesktopSessions !== "function") return false;
    try {
      return (await options.refreshDesktopSessions()) === true;
    } catch {
      return false;
    }
  }

  /**
   * Witness marks a LiveSession as replayed after the first client resumes it.
   * A second client then receives shown=0 (no history events at all). Passing
   * a `before` cursor bypasses that guard and replays the requested page, so
   * phones can load history even when the desktop already opened the session.
   */
  async function resumeSessionForPhone(sessionId, limit) {
    let result = await rpc("session/resume", { sessionId, limit });
    const total = Number(result && result.total) || 0;
    const shown = Number(result && result.shown) || 0;
    if (shown === 0 && total > 0) {
      const cursor = Number(result && result.oldestIndex);
      result = await rpc("session/resume", {
        sessionId,
        limit,
        before: Number.isFinite(cursor) && cursor > 0 ? cursor : Number.MAX_SAFE_INTEGER,
      });
    }
    return result;
  }

  function attachmentTextSuffix(attachments) {
    if (!attachments.length) return "";
    return "\n\n" + attachments
      .map((item) => `${item.kind === "image" ? "[图片]" : "[文件]"} ${item.name}`)
      .join("\n");
  }

  function pruneExpiredUploads() {
    const cutoff = Date.now() - UPLOAD_TTL_MS;
    for (const [id, item] of uploads) {
      if (item.createdAt < cutoff) uploads.delete(id);
    }
  }

  function uploadRootDir() {
    return path.resolve(userDataDir, "remote-uploads");
  }

  function uploadSessionDir(sessionId) {
    const root = uploadRootDir();
    const dir = path.resolve(root, sessionId);
    if (dir === root || !dir.startsWith(root + path.sep)) {
      throw new HttpError(400, "sessionId 无效");
    }
    return dir;
  }

  function pruneUploadDirectory() {
    const root = uploadRootDir();
    const cutoff = Date.now() - UPLOAD_TTL_MS;
    try {
      for (const sessionDir of fs.readdirSync(root, { withFileTypes: true })) {
        if (!sessionDir.isDirectory()) continue;
        const dir = path.join(root, sessionDir.name);
        for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!file.isFile()) continue;
          const filePath = path.join(dir, file.name);
          try {
            if (fs.statSync(filePath).mtimeMs < cutoff) fs.unlinkSync(filePath);
          } catch {
            /* raced cleanup */
          }
        }
        try {
          if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* no upload directory yet */
    }
  }

  function uploadDiskUsage() {
    const root = uploadRootDir();
    const stack = [root];
    let files = 0;
    let bytes = 0;
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          try {
            const stat = fs.statSync(full);
            files += 1;
            bytes += stat.size;
          } catch {
            /* raced cleanup */
          }
        }
      }
    }
    return { files, bytes };
  }

  function withUploadLock(task) {
    const next = uploadChain.then(task, task);
    uploadChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function consumeUploadRate(deviceId) {
    const now = Date.now();
    const recent = (uploadRates.get(deviceId) || []).filter((at) => now - at < 60_000);
    if (recent.length >= uploadLimits.maxPerMinute) {
      uploadRates.set(deviceId, recent);
      throw new HttpError(429, "附件上传过于频繁，请稍后再试");
    }
    recent.push(now);
    uploadRates.set(deviceId, recent);
  }

  async function handleUpload(req, res, url, device) {
    const sessionId = requireSessionId(url.searchParams.get("sessionId"));
    const requestedKind = url.searchParams.get("kind") === "image" ? "image" : "file";
    const mimeHeader = String(req.headers["content-type"] || "application/octet-stream")
      .split(";")[0].trim().toLowerCase();
    const mime = mimeHeader === "image/jpg" ? "image/jpeg" : mimeHeader;
    const isImage = requestedKind === "image" && Object.prototype.hasOwnProperty.call(IMAGE_EXTENSIONS, mime);
    const kind = isImage ? "image" : "file";
    const fallbackName = kind === "image" ? `image${IMAGE_EXTENSIONS[mime]}` : "attachment";
    const name = safeUploadName(url.searchParams.get("name"), fallbackName);
    const data = await readBinary(req, kind === "image" ? MAX_IMAGE_BYTES : MAX_FILE_BYTES);
    if (!data.length) throw new HttpError(400, "附件内容为空");

    return withUploadLock(async () => {
      pruneExpiredUploads();
      pruneUploadDirectory();
      consumeUploadRate(device.id);
      const usage = uploadDiskUsage();
      if (
        usage.files + 1 > uploadLimits.maxFiles ||
        usage.bytes + data.length > uploadLimits.maxTotalBytes
      ) {
        throw new HttpError(413, "附件存储配额已满，请清理旧附件后再试");
      }
      const dir = uploadSessionDir(sessionId);
      fs.mkdirSync(dir, { recursive: true });
      const id = `up-${crypto.randomBytes(12).toString("hex")}`;
      const originalExt = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 12);
      const diskName = `${id}${originalExt || (kind === "image" ? IMAGE_EXTENSIONS[mime] : "")}`;
      const filePath = path.join(dir, diskName);
      fs.writeFileSync(filePath, data, { mode: 0o600 });
      const record = {
        id, path: filePath, name, kind, mime, size: data.length, sessionId, createdAt: Date.now(),
      };
      uploads.set(id, record);
      audit("upload", { deviceId: device.id, sessionId, uploadId: id, kind, name, bytes: data.length });
      return writeJson(res, 200, {
        ok: true,
        upload: { id, name, kind, mime, size: data.length },
      });
    });
  }

  function touchSession(sessionId, patch) {
    if (!sessionId) return;
    const current = sessionHints.get(sessionId) || {};
    sessionHints.set(sessionId, { ...current, ...patch });
  }

  /** Re-read metadata of a live session after a Witness restart. The server's
   * session/list response omits persisted fields for live sessions, so the
   * phone would otherwise see an untitled "新会话" sorted out of order. */
  async function diskMeta(sessionId) {
    if (!isValidSessionId(sessionId)) return null;
    const file = path.join(userDataDir, "sessions", `${sessionId}.jsonl`);
    try {
      const stat = await fs.promises.stat(file);
      const cached = diskMetaCache.get(sessionId);
      if (cached && cached.mtimeMs === stat.mtimeMs) return cached;
      let title = "";
      let firstPrompt = "";
      let turnCount = 0;
      const input = fs.createReadStream(file, { encoding: "utf8" });
      const lines = createInterface({ input, crlfDelay: Infinity });
      for await (const line of lines) {
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event && event.type === "thread/title" && typeof event.title === "string") {
          title = event.title;
        }
        if (event && event.type === "turn/start") turnCount++;
        if (event && event.type === "item/user" && !firstPrompt) {
          if (typeof event.content === "string") firstPrompt = event.content;
          else if (Array.isArray(event.content)) {
            const block = event.content.find((b) => b && b.type === "text" && typeof b.text === "string");
            if (block) firstPrompt = block.text;
          }
        }
      }
      const meta = {
        mtimeMs: stat.mtimeMs,
        title,
        firstPrompt: String(firstPrompt || "").replace(/\s+/g, " ").trim(),
        turnCount,
        updatedAt: new Date(stat.mtimeMs).toISOString(),
      };
      diskMetaCache.set(sessionId, meta);
      return meta;
    } catch {
      return null;
    }
  }

  async function enrichSessions(sessions) {
    return Promise.all(sessions.map(async (session) => {
      if (!session || typeof session !== "object") return session;
      const hint = sessionHints.get(session.id);
      const disk = await diskMeta(session.id);
      if (!hint && !disk) return session;
      return {
        ...session,
        title: session.title || disk?.title || hint?.title || "",
        firstPrompt: session.firstPrompt || disk?.firstPrompt || hint?.firstPrompt || "",
        updatedAt: session.updatedAt || disk?.updatedAt || hint?.updatedAt || "",
        turnCount: typeof session.turnCount === "number"
          ? session.turnCount
          : (disk ? disk.turnCount : (hint?.turnCount || 0)),
      };
    }));
  }

  function sendPendingApprovals(client, sessionId) {
    for (const payload of pendingApprovalPayloads(sessionId)) writeSse(client, payload);
  }

  function announceStatus(extra = {}) {
    broadcast({
      method: "remote/status",
      params: {
        ready: serverAvailable(),
        enabled: config.enabled === true,
        version: VERSION,
        at: Date.now(),
        ...extra,
      },
    });
  }

  function rpc(method, params, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      const id = `${RPC_PREFIX}${process.pid}-${Date.now()}-${++rpcSeq}`;
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        reject(new HttpError(504, "Witness 本地服务响应超时"));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer, method });
      const sent = sendLine(JSON.stringify({ id, method, params }));
      if (!sent) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new HttpError(503, "Witness 本地服务未就绪"));
      }
    });
  }

  /**
   * Mirror the desktop's current model/permission selection without ever
   * exposing its API key to the phone. Electron's main process reads these
   * values from its own renderer and calls the server with them, exactly as
   * the desktop would when sending a prompt.
   */
  async function desktopSelection() {
    if (typeof options.getSelection !== "function") return {};
    try {
      const raw = await options.getSelection();
      if (!raw || typeof raw !== "object") return {};
      const out = {};
      for (const key of ["model", "provider", "apiKey", "baseURL", "reasoningEffort", "permission"]) {
        if (typeof raw[key] === "string" && raw[key]) out[key] = raw[key];
      }
      if (raw.mode === "expert" || raw.mode === "minimal") out.mode = raw.mode;
      if (raw.sandbox === "workspace" || raw.sandbox === "trusted" || raw.sandbox === "off") {
        out.sandbox = raw.sandbox;
      }
      return out;
    } catch {
      return {};
    }
  }

  // A provider is also usable when its key lives in core config
  // (~/.witness-harness/config.json keys[keyEnv] or the process env)
  // rather than renderer localStorage — the server falls back to the
  // same sources (core/config.ts), so listing it here is honest.
  // Presence only; key values never leave this process.
  function coreConfigHasKey(keyEnv) {
    if (!keyEnv) return false;
    if (typeof options.coreKeyProbe === "function") {
      try {
        return options.coreKeyProbe(keyEnv) === true;
      } catch {
        return false;
      }
    }
    if (process.env[keyEnv]) return true;
    try {
      const file = path.join(os.homedir(), ".witness-harness", "config.json");
      const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
      const value = cfg && cfg.keys ? cfg.keys[keyEnv] : "";
      return typeof value === "string" && value.length > 0;
    } catch {
      return false;
    }
  }

  function modelState(context) {
    const ctx = context && typeof context === "object" ? context : {};
    const builtinIds = new Set(BUILTIN_PROVIDERS.map((p) => p.id));
    const providers = [];
    for (const provider of BUILTIN_PROVIDERS) providers.push(provider);
    if (Array.isArray(ctx.pluginProviders)) {
      for (const plugin of ctx.pluginProviders) {
        if (!plugin || typeof plugin.id !== "string" || !plugin.id || builtinIds.has(plugin.id)) continue;
        if (!Array.isArray(plugin.models)) continue;
        providers.push({
          id: plugin.id,
          label: typeof plugin.label === "string" && plugin.label ? plugin.label : plugin.id,
          models: plugin.models
            .filter((m) => m && typeof m.id === "string" && m.id)
            .map((m) => ({
              id: m.id,
              label: typeof m.label === "string" && m.label ? m.label : m.id,
              hint: typeof m.hint === "string" ? m.hint : "",
            })),
          authAvailable: plugin.authAvailable === true,
        });
      }
    }
    const configured = new Set(
      Array.isArray(ctx.appliedProviders)
        ? ctx.appliedProviders.filter((id) => typeof id === "string")
        : [],
    );
    const hasKeys = ctx.hasKeys && typeof ctx.hasKeys === "object" ? ctx.hasKeys : {};
    for (const provider of providers) {
      if (hasKeys[provider.id] === true || provider.authAvailable === true) configured.add(provider.id);
    }
    for (const provider of providers) {
      if (provider.keyEnv && coreConfigHasKey(provider.keyEnv)) configured.add(provider.id);
    }
    const customs = ctx.customModels && typeof ctx.customModels === "object" ? ctx.customModels : {};
    const models = [];
    for (const provider of providers) {
      if (!configured.has(provider.id)) continue;
      const seen = new Set();
      for (const m of (provider.models || [])) {
        if (!m || !m.id || seen.has(m.id)) continue;
        seen.add(m.id);
        models.push({
          id: m.id,
          label: m.label || m.id,
          hint: m.hint || "",
          provider: provider.id,
          providerLabel: provider.label,
        });
      }
      const extras = Array.isArray(customs[provider.id]) ? customs[provider.id] : [];
      for (const id of extras) {
        if (typeof id !== "string" || !id || seen.has(id)) continue;
        seen.add(id);
        models.push({
          id, label: id, hint: "自定义", provider: provider.id, providerLabel: provider.label,
        });
      }
    }
    const prefs = ctx.prefs && typeof ctx.prefs === "object" ? ctx.prefs : {};
    let providerId = typeof prefs.providerId === "string" && prefs.providerId ? prefs.providerId : "deepseek";
    let modelId = typeof prefs.modelId === "string" && prefs.modelId ? prefs.modelId : "deepseek-flash";
    const customForProvider = Array.isArray(customs[providerId]) ? customs[providerId] : [];
    if (providerId === "deepseek" && modelId === "deepseek-v4.1-flash" && !customForProvider.includes(modelId)) {
      modelId = "deepseek-flash";
    }
    const current = models.find((m) => m.provider === providerId && m.id === modelId)
      || models.find((m) => m.id === modelId)
      || {
        id: modelId,
        label: modelId,
        provider: providerId,
        providerLabel: providers.find((p) => p.id === providerId)?.label || providerId,
      };
    return {
      current: {
        modelId: current.id,
        label: current.label,
        provider: current.provider,
        providerLabel: current.providerLabel,
      },
      models,
    };
  }

  async function currentModelState() {
    let context = null;
    if (typeof options.getModelContext === "function") {
      try {
        context = await options.getModelContext();
      } catch {
        context = null;
      }
    }
    return modelState(context);
  }

  function resolveApproval(id, decision, source) {
    const item = pendingApprovals.get(id);
    if (!item) return false;
    if (source === "mobile" && !MOBILE_DECISIONS.has(decision)) return false;
    pendingApprovals.delete(id);
    broadcast({
      method: "remote/approval_resolved",
      params: {
        approvalId: id,
        sessionId: item.sessionId,
        callId: item.callId,
        decision,
        source,
        at: Date.now(),
      },
    });
    return true;
  }

  /** Returns true when the line belongs to the remote client and must not go
   * to the desktop renderer. */
  function handleServerLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return false;
    }
    if (!msg || typeof msg !== "object") return false;

    if (msg.method === undefined && msg.id !== undefined && desktopReplays.has(String(msg.id))) {
      const info = desktopReplays.get(String(msg.id));
      desktopReplays.delete(String(msg.id));
      const ok = !msg.error;
      broadcast({
        method: "remote/replay_finished",
        params: { sessionId: info.sessionId, older: info.older, ok, at: Date.now() },
      });
      if (ok && !info.older) {
        for (const payload of pendingApprovalPayloads(info.sessionId)) broadcast(payload);
      }
      return false;
    }

    if (msg.method === undefined && msg.id !== undefined && desktopListMutations.has(String(msg.id))) {
      const method = desktopListMutations.get(String(msg.id));
      desktopListMutations.delete(String(msg.id));
      if (!msg.error) {
        broadcast({
          method: "remote/sessions_changed",
          params: { reason: method, source: "desktop", at: Date.now() },
        });
      }
      return false;
    }

    if (
      typeof msg.id === "string" &&
      msg.id.startsWith(RPC_PREFIX) &&
      msg.method === undefined
    ) {
      const entry = pending.get(msg.id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(msg.id);
        if (msg.error) {
          const message = errorText(msg.error);
          const status = msg.error.code === -32602 || msg.error.code === -32601 ? 400 : 502;
          entry.reject(new HttpError(status, message));
        } else {
          entry.resolve(msg.result ?? {});
        }
      }
      return true;
    }

    if (!serverReady) {
      serverReady = true;
      announceStatus();
    }

    if (msg.method === "session/request_permission" && msg.id !== undefined) {
      const p = msg.params || {};
      const item = {
        id: String(msg.id),
        sessionId: String(p.sessionId || ""),
        callId: String(p.callId || ""),
        name: String(p.name || "tool"),
        reason: String(p.reason || ""),
        turnId: typeof p.turnId === "string" ? p.turnId : undefined,
        createdAt: Date.now(),
      };
      pendingApprovals.set(item.id, item);
      broadcast(msg);
      return false;
    }

    if (msg.method === "session/update") {
      const params = msg.params || {};
      const update = params.update || {};
      if (typeof params.sessionId === "string") {
        if (update.type === "session_title" && typeof update.title === "string") {
          touchSession(params.sessionId, { title: update.title, updatedAt: new Date().toISOString() });
        } else if (update.type === "agent_start" || update.type === "turn_start") {
          touchSession(params.sessionId, { running: true, updatedAt: new Date().toISOString() });
        } else if (update.type === "agent_end") {
          touchSession(params.sessionId, { running: false, updatedAt: new Date().toISOString() });
        } else if (update.type && update.type !== "approval_request") {
          touchSession(params.sessionId, { updatedAt: new Date().toISOString() });
        }
      }
      if (update.type === "approval_timeout" && typeof update.approvalId === "string") {
        pendingApprovals.delete(update.approvalId);
      }
      broadcast(msg);
      return false;
    }

    if (msg.method === "error" || (msg.method !== undefined && msg.id === undefined)) {
      broadcast(msg);
    }
    return false;
  }

  /** Observe lines typed by the desktop renderer into the server. This is how
   * the bridge learns that the desktop answered an approval request. */
  function observeClientLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    // The desktop renderer re-uses the server's history replay whenever the
    // user switches sessions. Those notifications are broadcast to every SSE
    // client indistinguishable from live stream events. Tell phones where a
    // replay begins and ends so they replace history instead of appending it.
    if (
      msg.method === "session/resume" &&
      msg.id !== undefined &&
      msg.params &&
      typeof msg.params.sessionId === "string"
    ) {
      const resumeId = String(msg.id);
      const info = {
        sessionId: msg.params.sessionId,
        older: typeof msg.params.before === "number",
      };
      desktopReplays.set(resumeId, info);
      broadcast({
        method: "remote/replay_started",
        params: { sessionId: info.sessionId, older: info.older, at: Date.now() },
      });
      return;
    }
    if (msg.method !== undefined) {
      if (msg.id !== undefined && DESKTOP_LIST_METHODS.has(msg.method)) {
        desktopListMutations.set(String(msg.id), msg.method);
      }
      // The server streams assistant/tool events but never a live user_message
      // for a prompt. Mirror the desktop's optimistic bubble to paired phones
      // so the other side sees the user's message immediately, not after a
      // later history reload.
      if (
        msg.method === "session/prompt" &&
        msg.params &&
        typeof msg.params.sessionId === "string"
      ) {
        const attachments = Array.isArray(msg.params.attachments)
          ? msg.params.attachments.flatMap((item) => {
              if (!item || typeof item !== "object") return [];
              const filePath = typeof item.path === "string" ? item.path : "";
              const name = typeof item.name === "string" && item.name
                ? item.name
                : (filePath ? path.basename(filePath) : "");
              if (!name) return [];
              return [{ kind: item.kind === "image" ? "image" : "file", name }];
            })
          : [];
        touchSession(msg.params.sessionId, { updatedAt: new Date().toISOString() });
        broadcast({
          method: "remote/user_prompt",
          params: {
            sessionId: msg.params.sessionId,
            text: typeof msg.params.text === "string" ? msg.params.text : "",
            attachments,
            source: "desktop",
            at: Date.now(),
          },
        });
      }
      return;
    }
    if (typeof msg.id !== "string" || !msg.id.startsWith("approval-")) {
      return;
    }
    const result = msg.result && typeof msg.result === "object" ? msg.result : {};
    const decision = DECISIONS.has(result.decision) ? result.decision : "decline";
    resolveApproval(msg.id, decision, "desktop");
  }

  function onServerReset() {
    serverReady = false;
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new HttpError(503, "Witness 本地服务已重启，请重试"));
    }
    pendingApprovals.clear();
    desktopReplays.clear();
    desktopListMutations.clear();
    announceStatus();
  }

  function authDevice(req) {
    const header = req.headers.authorization || "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return null;
    const hash = sha256(match[1].trim());
    let found = null;
    for (const device of config.devices) {
      if (safeEqual(device.tokenHash, hash)) found = device;
    }
    if (!found) return null;
    found.lastSeenAt = new Date().toISOString();
    if (Date.now() - lastSeenPersistAt > 60_000) {
      lastSeenPersistAt = Date.now();
      persist();
    }
    return found;
  }

  function pairAttemptsRecent() {
    const cutoff = Date.now() - 10 * 60 * 1000;
    pairFailures = pairFailures.filter((t) => t > cutoff);
    return pairFailures;
  }

  function pairingActive() {
    return Boolean(
      config.pairing &&
        typeof config.pairing.codeHash === "string" &&
        Number(config.pairing.expiresAt) > Date.now(),
    );
  }

  function clearExpiredPairing() {
    if (config.pairing && Number(config.pairing.expiresAt) <= Date.now()) {
      config.pairing = null;
      persist();
    }
  }

  function handlePair(body) {
    clearExpiredPairing();
    if (!pairingActive()) throw new HttpError(410, "配对码已失效，请在电脑上重新生成");
    const recent = pairAttemptsRecent();
    if (recent.length >= 20) throw new HttpError(429, "配对尝试过于频繁，请稍后再试");
    const code = requireString(body.code, "配对码", 256);
    if (!safeEqual(sha256(code), config.pairing.codeHash)) {
      pairFailures.push(Date.now());
      config.pairing.attempts = Number(config.pairing.attempts || 0) + 1;
      if (config.pairing.attempts >= 8) config.pairing = null;
      persist();
      audit("pair_failed", {});
      throw new HttpError(410, "配对码不正确或已失效");
    }
    if (config.devices.length >= 8) {
      throw new HttpError(409, "已配对设备已达上限，请先在电脑上撤销旧设备");
    }
    const name = requireString(body.deviceName || "Android", "设备名称", 64);
    const token = randomToken(32);
    const device = {
      id: `dev-${crypto.randomBytes(8).toString("hex")}`,
      name,
      tokenHash: sha256(token),
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };
    config.devices.push(device);
    config.pairing = null;
    persist();
    audit("paired", { deviceId: device.id, deviceName: name });
    log(`paired device ${device.id} (${name})`);
    return {
      ok: true,
      deviceId: device.id,
      deviceName: device.name,
      token,
      serverName: os.hostname(),
      serverVersion: VERSION,
    };
  }

  async function handlePublic(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    let url;
    try {
      url = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      return writeJson(res, 400, { ok: false, error: "无效请求" });
    }
    if (config.enabled !== true || publicAccessClosed) {
      return writeJson(res, 503, { ok: false, error: "远程访问已关闭" });
    }
    if (req.method === "GET" && url.pathname === "/healthz") {
      return writeJson(res, 200, { ok: true, service: "witness-remote", version: VERSION });
    }

    try {
      if (req.method === "POST" && url.pathname === "/v1/pair") {
        const body = await readJson(req, 32 * 1024);
        return writeJson(res, 200, handlePair(body));
      }

      const device = authDevice(req);
      if (!device) {
        return writeJson(res, 401, { ok: false, error: "设备未授权或已被撤销" });
      }

      if (req.method === "POST" && url.pathname === "/v1/uploads") {
        return await handleUpload(req, res, url, device);
      }

      if (req.method === "GET" && url.pathname === "/v1/status") {
        return writeJson(res, 200, {
          ok: true,
          ready: serverAvailable(),
          serverName: os.hostname(),
          serverVersion: VERSION,
          deviceId: device.id,
          deviceName: device.name,
        });
      }

      if (req.method === "GET" && url.pathname === "/v1/events") {
        const existing = [...sseClients]
          .filter((client) => client.deviceId === device.id)
          .sort((a, b) => a.createdAt - b.createdAt);
        while (existing.length >= MAX_SSE_PER_DEVICE) {
          closeSse(existing.shift());
        }
        if (sseClients.size >= MAX_SSE_TOTAL) {
          return writeJson(res, 429, { ok: false, error: "实时连接数已达上限，请稍后重试" });
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        const client = { res, deviceId: device.id, closed: false, createdAt: Date.now() };
        sseClients.add(client);
        res.write(": witness-remote\n\n");
        writeSse(client, {
          method: "remote/hello",
          params: {
            ready: serverAvailable(),
            enabled: true,
            serverName: os.hostname(),
            serverVersion: VERSION,
          },
        });
        sendPendingApprovals(client);
        const onClose = () => closeSse(client);
        req.on("close", onClose);
        res.on("error", onClose);
        return;
      }

      if (req.method === "GET" && url.pathname === "/v1/sessions") {
        const result = await rpc("session/list", {});
        return writeJson(res, 200, { ok: true, sessions: await enrichSessions(result.sessions || []) });
      }

      if (req.method === "GET" && url.pathname === "/v1/models") {
        const state = await currentModelState();
        return writeJson(res, 200, { ok: true, ...state });
      }

      if (req.method === "POST") {
        const body = await readJson(req);
        if (url.pathname === "/v1/sessions/new") {
          const selection = await desktopSelection();
          const result = await rpc("session/new", selection);
          touchSession(result.sessionId, {
            title: "新会话",
            updatedAt: new Date().toISOString(),
            turnCount: 0,
          });
          audit("session_new", { deviceId: device.id, sessionId: result.sessionId });
          notifySessionsChanged(device.id, "session_new");
          void refreshDesktopSessions();
          return writeJson(res, 200, { ok: true, ...result });
        }
        if (url.pathname === "/v1/sessions/archive") {
          const sessionId = requireSessionId(body.sessionId);
          const archived = body.archived !== false;
          const result = await rpc("witness/sessions/archive", { sessionId, archived });
          if (result && result.ok === false) {
            throw new HttpError(404, "会话不存在，或无法更新归档状态");
          }
          audit("session_archive", { deviceId: device.id, sessionId, archived });
          notifySessionsChanged(device.id, archived ? "session_archived" : "session_unarchived");
          void refreshDesktopSessions();
          return writeJson(res, 200, { ok: true, sessionId, archived });
        }
        if (url.pathname === "/v1/sessions/resume") {
          const sessionId = requireSessionId(body.sessionId);
          const limit = Math.min(300, Math.max(1, Number(body.limit) || 120));
          const result = await resumeSessionForPhone(sessionId, limit);
          audit("session_resume", { deviceId: device.id, sessionId });
          for (const pendingPayload of pendingApprovalPayloads(sessionId)) {
            broadcast(pendingPayload);
          }
          return writeJson(res, 200, { ok: true, ...result });
        }
        if (url.pathname === "/v1/prompt") {
          const sessionId = requireSessionId(body.sessionId);
          const rawText = typeof body.text === "string" ? body.text.trim() : "";
          const suppliedAttachments = Array.isArray(body.attachments) ? body.attachments : [];
          if (!rawText && suppliedAttachments.length === 0) {
            throw new HttpError(400, "消息不能为空");
          }
          if (rawText.length > MAX_PROMPT_CHARS) throw new HttpError(400, "消息过长");
          if (suppliedAttachments.length > MAX_ATTACHMENTS) {
            throw new HttpError(400, `最多发送 ${MAX_ATTACHMENTS} 个附件`);
          }
          pruneExpiredUploads();
          const resolvedUploads = [];
          for (const item of suppliedAttachments) {
            const id = typeof item === "string" ? item : (item && typeof item.id === "string" ? item.id : "");
            const upload = uploads.get(id);
            if (!upload || upload.sessionId !== sessionId) {
              throw new HttpError(409, "附件已失效，请重新添加附件");
            }
            resolvedUploads.push(upload);
          }
          const displayAttachments = resolvedUploads.map((upload) => ({
            kind: upload.kind,
            name: upload.name,
          }));
          const imageAttachments = [];
          const previewImages = [];
          const filePaths = [];
          for (const upload of resolvedUploads) {
            if (upload.kind === "image") {
              imageAttachments.push({ kind: "image", path: upload.path, name: upload.name });
              try {
                previewImages.push({
                  mimeType: upload.mime,
                  data: fs.readFileSync(upload.path).toString("base64"),
                });
              } catch {
                /* preview only; server reads the file itself */
              }
            } else {
              filePaths.push(upload.path);
            }
          }
          const shownText = rawText || "请查看我发送的附件。";
          const displayText = (shownText + attachmentTextSuffix(displayAttachments)).trim();
          const finalText = shownText + (filePaths.length
            ? `\n\n附加上下文：${filePaths.join(", ")}`
            : "");
          const selection = await desktopSelection();
          const promptParams = { sessionId, text: finalText, ...selection };
          if (imageAttachments.length) promptParams.attachments = imageAttachments;

          // Inject the live user bubble before sending the prompt. The server
          // emits no live user_message; without this other devices see the
          // assistant stream with no preceding user turn until a later reload.
          broadcast({
            method: "remote/user_prompt",
            params: {
              sessionId,
              text: shownText,
              attachments: displayAttachments,
              source: "mobile",
              at: Date.now(),
            },
          }, device.id);
          if (typeof options.sendToRenderer === "function") {
            try {
              const fileNames = resolvedUploads
                .filter((upload) => upload.kind !== "image")
                .map((upload) => upload.name);
              const desktopText = shownText + (fileNames.length
                ? `\n\n[文件] ${fileNames.join("、")}`
                : "");
              options.sendToRenderer({
                method: "session/update",
                params: {
                  sessionId,
                  update: {
                    type: "user_message",
                    text: desktopText,
                    ...(previewImages.length ? { images: previewImages } : {}),
                  },
                },
              });
            } catch {
              /* mirroring the live bubble must never block the actual prompt */
            }
          }

          const result = await rpc("session/prompt", promptParams);
          touchSession(sessionId, { running: true, updatedAt: new Date().toISOString() });
          audit("prompt", {
            deviceId: device.id,
            sessionId,
            chars: rawText.length,
            attachments: resolvedUploads.length,
          });
          return writeJson(res, 200, { ok: true, ...result });
        }
        if (url.pathname === "/v1/steer") {
          const sessionId = requireSessionId(body.sessionId);
          const text = requireString(body.text, "插话", 20_000);
          const result = await rpc("session/steer", { sessionId, text });
          audit("steer", { deviceId: device.id, sessionId, chars: text.length });
          return writeJson(res, 200, { ok: true, ...result });
        }
        if (url.pathname === "/v1/cancel") {
          const sessionId = requireSessionId(body.sessionId);
          const result = await rpc("session/cancel", { sessionId });
          audit("cancel", { deviceId: device.id, sessionId });
          return writeJson(res, 200, { ok: true, ...result });
        }
        if (url.pathname === "/v1/model") {
          const provider = requireString(body.provider, "provider", 100);
          const model = requireString(body.model, "model", 240);
          const state = await currentModelState();
          const choice = state.models.find((m) => m.provider === provider && m.id === model);
          if (!choice) {
            throw new HttpError(409, "这个模型当前不可用或服务未配置。请先在电脑端完成模型服务配置。");
          }
          const sessions = await rpc("session/list", {});
          if ((sessions.sessions || []).some((session) => session && session.running === true)) {
            throw new HttpError(409, "有任务正在执行，请先停止任务再切换模型。");
          }
          if (typeof options.applyModelSelection !== "function") {
            throw new HttpError(503, "电脑端模型切换功能尚未就绪。");
          }
          const applied = await options.applyModelSelection({
            provider: choice.provider,
            model: choice.id,
            label: choice.label,
            providerLabel: choice.providerLabel,
          });
          if (!applied || applied.ok !== true) {
            throw new HttpError(502, (applied && applied.error) || "电脑端 Witness 没有确认模型切换，请稍后重试。");
          }
          audit("model_switch", {
            deviceId: device.id,
            provider: choice.provider,
            model: choice.id,
          });
          broadcast({
            method: "remote/model_changed",
            params: {
              modelId: choice.id,
              label: choice.label,
              provider: choice.provider,
              providerLabel: choice.providerLabel,
              source: "mobile",
              at: Date.now(),
            },
          });
          const next = await currentModelState();
          return writeJson(res, 200, { ok: true, ...next });
        }
        if (url.pathname === "/v1/approvals/decide") {
          const approvalId = requireString(body.approvalId, "approvalId", 256);
          const decision = String(body.decision || "");
          if (!MOBILE_DECISIONS.has(decision)) throw new HttpError(400, "手机端只能选择允许一次或拒绝");
          pruneExpiredApprovals();
          const item = pendingApprovals.get(approvalId);
          if (!item) throw new HttpError(409, "审批已失效或已被其他设备处理");
          const sent = sendLine(JSON.stringify({ id: approvalId, result: { decision } }));
          if (!sent) throw new HttpError(503, "Witness 本地服务未就绪");
          resolveApproval(approvalId, decision, "mobile");
          audit("approval", {
            deviceId: device.id,
            sessionId: item.sessionId,
            approvalId,
            tool: item.name,
            decision,
          });
          return writeJson(res, 200, { ok: true, approvalId, decision });
        }
      }

      return writeJson(res, 404, { ok: false, error: "接口不存在" });
    } catch (err) {
      if (res.writableEnded) return;
      const status = err instanceof HttpError ? err.status : 500;
      if (!(err instanceof HttpError)) log(`request error: ${errorText(err)}`);
      return writeJson(res, status, { ok: false, error: errorText(err) });
    }
  }

  function adminAuthorized(req) {
    const value = req.headers["x-witness-admin"];
    return typeof value === "string" && safeEqual(value, config.adminToken);
  }

  async function handleAdmin(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    if (!adminAuthorized(req)) return writeJson(res, 401, { ok: false, error: "未授权" });
    let url;
    try {
      url = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      return writeJson(res, 400, { ok: false, error: "无效请求" });
    }
    try {
      if (req.method === "GET" && url.pathname === "/admin/status") {
        return writeJson(res, 200, {
          ok: true,
          version: VERSION,
          enabled: config.enabled === true,
          publicPort: boundPublicPort,
          adminPort: boundAdminPort,
          publicUrl: config.publicUrl || "",
          serverReady: serverAvailable(),
          devices: config.devices.map(publicDevice),
          pairingActive: pairingActive(),
          pairingExpiresAt: pairingActive() ? new Date(config.pairing.expiresAt).toISOString() : null,
          dataDir: userDataDir,
        });
      }
      if (req.method === "POST") {
        const body = await readJson(req, 32 * 1024);
        if (url.pathname === "/admin/pair/new") {
          if (config.enabled !== true || !publicServer) {
            throw new HttpError(409, "远程访问已关闭，请先运行 on");
          }
          if (!config.publicUrl) {
            throw new HttpError(409, "尚未配置公网地址，请先运行 setup");
          }
          const code = randomToken(18);
          const expiresAt = Date.now() + PAIR_TTL_MS;
          config.pairing = {
            codeHash: sha256(code),
            createdAt: new Date().toISOString(),
            expiresAt,
            attempts: 0,
          };
          pairFailures = [];
          persist();
          const targetUrl = config.publicUrl;
          const payload = `witnessremote://pair?url=${encodeURIComponent(targetUrl)}&code=${encodeURIComponent(code)}`;
          audit("pair_created", { expiresAt: new Date(expiresAt).toISOString() });
          let qrDataUrl = "";
          try {
            qrDataUrl = await QRCode.toDataURL(payload, {
              margin: 2,
              width: 360,
              errorCorrectionLevel: "M",
              color: { dark: "#0b0b0b", light: "#ffffff" },
            });
          } catch {
            /* the plain link/code still works without the image */
          }
          return writeJson(res, 200, {
            ok: true,
            code,
            url: targetUrl,
            expiresAt,
            payload,
            qrDataUrl,
          });
        }
        if (url.pathname === "/admin/pair/cancel") {
          config.pairing = null;
          persist();
          return writeJson(res, 200, { ok: true });
        }
        if (url.pathname === "/admin/devices/revoke") {
          const id = requireString(body.id, "设备 ID", 128);
          const before = config.devices.length;
          config.devices = config.devices.filter((d) => d.id !== id);
          if (config.devices.length === before) throw new HttpError(404, "设备不存在");
          persist();
          for (const client of [...sseClients]) {
            if (client.deviceId === id) {
              try {
                client.res.write(": revoked\n\n");
              } catch {
                /* ignore */
              }
              closeSse(client);
            }
          }
          audit("device_revoked", { deviceId: id });
          return writeJson(res, 200, { ok: true });
        }
        if (url.pathname === "/admin/config") {
          const raw = requireString(body.publicUrl, "公网地址", 300);
          let parsed;
          try {
            parsed = new URL(raw);
          } catch {
            throw new HttpError(400, "公网地址格式无效");
          }
          const local = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
          if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) {
            throw new HttpError(400, "公网地址必须使用 HTTPS");
          }
          if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
            throw new HttpError(400, "请填写站点根地址，不带路径或参数");
          }
          config.publicUrl = parsed.origin;
          persist();
          return writeJson(res, 200, { ok: true, publicUrl: config.publicUrl });
        }
        if (url.pathname === "/admin/power") {
          const enabled = body.enabled === true;
          config.enabled = enabled;
          persist();
          if (enabled) {
            await ensurePublicServer();
            await applyFunnelMapping();
          } else {
            disablePublicAccess("disabled");
            clearFunnelMapping();
          }
          announceStatus();
          audit(enabled ? "enabled" : "disabled", {});
          return writeJson(res, 200, { ok: true, enabled });
        }
      }
      return writeJson(res, 404, { ok: false, error: "管理接口不存在" });
    } catch (err) {
      return writeJson(res, err instanceof HttpError ? err.status : 500, {
        ok: false,
        error: errorText(err),
      });
    }
  }

  function ensurePublicServer() {
    return new Promise((resolve, reject) => {
      if (publicServer) {
        publicAccessClosed = false;
        return resolve();
      }
      const candidate = http.createServer((req, res) => {
        void handlePublic(req, res).catch((err) => {
          if (!res.headersSent) writeJson(res, 500, { ok: false, error: errorText(err) });
        });
      });
      candidate.requestTimeout = 60_000;
      candidate.headersTimeout = 20_000;
      candidate.keepAliveTimeout = 65_000;
      candidate.on("clientError", (_err, socket) => {
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      });
      candidate.once("error", (err) => {
        reject(err);
      });
      candidate.listen(config.publicPort, "127.0.0.1", () => {
        publicServer = candidate;
        publicAccessClosed = false;
        boundPublicPort = candidate.address().port;
        log(`remote HTTPS backend listening on 127.0.0.1:${boundPublicPort}`);
        resolve();
      });
    });
  }

  /**
   * Pausing remote access must NOT release the port that Tailscale Funnel
   * points at: another local process could bind it and receive public HTTPS
   * traffic. Keep the listener bound in reject-all mode instead.
   */
  function disablePublicAccess(reason = "disabled") {
    publicAccessClosed = true;
    for (const client of [...sseClients]) {
      writeSse(client, {
        method: "remote/status",
        params: { ready: false, enabled: false, reason, at: Date.now() },
      });
      closeSse(client);
    }
  }

  async function applyFunnelMapping() {
    if (config.enabled !== true || !publicServer || !config.publicUrl) return;
    if (typeof options.ensureFunnel !== "function") return;
    try {
      const result = await options.ensureFunnel(boundPublicPort);
      if (result === false) log("Tailscale Funnel mapping was not refreshed");
    } catch (error) {
      log(`Tailscale Funnel refresh failed: ${errorText(error)}`);
    }
  }

  function clearFunnelMapping() {
    if (!config.publicUrl || typeof options.clearFunnel !== "function") return;
    try {
      options.clearFunnel();
    } catch (error) {
      log(`Tailscale Funnel cleanup failed: ${errorText(error)}`);
    }
  }

  function ensureAdminServer() {
    return new Promise((resolve, reject) => {
      if (adminServer) return resolve();
      const candidate = http.createServer((req, res) => {
        void handleAdmin(req, res).catch((err) => {
          if (!res.headersSent) writeJson(res, 500, { ok: false, error: errorText(err) });
        });
      });
      candidate.requestTimeout = 20_000;
      candidate.headersTimeout = 15_000;
      candidate.once("error", reject);
      candidate.listen(config.adminPort, "127.0.0.1", () => {
        adminServer = candidate;
        boundAdminPort = candidate.address().port;
        resolve();
      });
    });
  }

  const heartbeat = setInterval(() => {
    for (const client of [...sseClients]) {
      if (client.closed) continue;
      try {
        client.res.write(": ping\n\n");
      } catch {
        closeSse(client);
      }
    }
    pruneExpiredApprovals();
  }, 15_000);
  heartbeat.unref?.();

  async function start() {
    if (started) return;
    stopped = false;
    started = true;
    persist();
    pruneExpiredUploads();
    pruneUploadDirectory();
    await ensureAdminServer();
      if (config.enabled === true) {
        try {
          await ensurePublicServer();
          await applyFunnelMapping();
        } catch (err) {
        audit("start_error", { message: errorText(err) });
        log(`public listener failed: ${errorText(err)}`);
        throw err;
      }
    }
    audit("bridge_started", { publicPort: boundPublicPort });
  }

  function stop() {
    stopped = true;
    started = false;
    clearFunnelMapping();
    clearInterval(heartbeat);
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new HttpError(503, "远程桥接已停止"));
    }
    pendingApprovals.clear();
    for (const client of [...sseClients]) closeSse(client);
    try {
      publicServer?.closeAllConnections?.();
      publicServer?.close();
    } catch {
      /* ignore */
    }
    try {
      adminServer?.closeAllConnections?.();
      adminServer?.close();
    } catch {
      /* ignore */
    }
    publicServer = null;
    adminServer = null;
    boundPublicPort = 0;
    boundAdminPort = 0;
    uploadRates.clear();
    uploadChain = Promise.resolve();
  }

  return {
    start,
    stop,
    handleServerLine,
    observeClientLine,
    onServerReset,
    getConfigPath: () => configPath,
    getAdminPort: () => boundAdminPort,
    getPublicPort: () => boundPublicPort,
    adminFetch: async (method, pathname, body) => {
      if (!boundAdminPort) return { ok: false, error: "远程桥接尚未启动" };
      const verb = String(method || "").toUpperCase();
      const route = String(pathname || "");
      const allowedRoutes = ADMIN_ROUTES.get(verb);
      if (!allowedRoutes || !allowedRoutes.has(route)) {
        return { ok: false, error: "管理接口不存在" };
      }
      let response;
      try {
        response = await fetch(`http://127.0.0.1:${boundAdminPort}${route}`, {
          method: verb,
          headers: {
            "x-witness-admin": config.adminToken,
            ...(body ? { "content-type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(15_000),
        });
        return await response.json();
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
    getStatus: () => ({
      enabled: config.enabled === true,
      publicPort: boundPublicPort,
      adminPort: boundAdminPort,
      publicUrl: config.publicUrl || "",
      serverReady: serverAvailable(),
      devices: config.devices.length,
    }),
  };
}

module.exports = { createRemoteBridge };
