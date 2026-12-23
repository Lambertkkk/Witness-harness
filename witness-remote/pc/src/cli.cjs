"use strict";

const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const qrcode = require("qrcode-terminal");

const TAILSCALE_FALLBACKS = [
  "C:\\Program Files\\Tailscale\\tailscale.exe",
  "C:\\Program Files (x86)\\Tailscale\\tailscale.exe",
];

function dataDir() {
  return process.env.WITNESS_REMOTE_DATA_DIR || path.join(os.homedir(), "AppData", "Roaming", "witness-desktop");
}

function configPath() {
  return path.join(dataDir(), "remote-access.json");
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), "utf8"));
  } catch {
    return null;
  }
}

async function adminRequest(method, pathname, body) {
  const cfg = readConfig();
  if (!cfg || !cfg.adminToken || !cfg.adminPort) {
    throw new Error("桥接尚未启动。请先启动修改后的 Witness，再重试。");
  }
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${cfg.adminPort}${pathname}`, {
      method,
      headers: {
        "x-witness-admin": cfg.adminToken,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("连接不到本机桥接。请确认修改版 Witness 正在运行、远程访问已安装；若刚更新，请先重启 Witness。");
  }
  let json = null;
  try {
    json = await response.json();
  } catch {
    /* handled below */
  }
  if (!response.ok || !json?.ok) {
    throw new Error(json?.error || `桥接返回 HTTP ${response.status}`);
  }
  return json;
}

function tailscalePath() {
  return process.env.WITNESS_TAILSCALE_EXE || TAILSCALE_FALLBACKS.find((p) => fs.existsSync(p)) || "tailscale";
}

function tailscale(args, timeout = 30_000) {
  try {
    const stdout = execFileSync(tailscalePath(), args, {
      encoding: "utf8",
      timeout,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout: String(stdout || ""), stderr: "" };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err.stdout || ""),
      stderr: String(err.stderr || err.message || ""),
      code: err.status,
    };
  }
}

function tailscaleState() {
  const result = tailscale(["status", "--json"], 15_000);
  if (!result.ok) {
    return { ok: false, error: (result.stderr || result.stdout || "Tailscale 状态不可用").trim() };
  }
  try {
    const state = JSON.parse(result.stdout);
    if (state.BackendState !== "Running") {
      return {
        ok: false,
        error: `Tailscale 当前状态为 ${state.BackendState || "未知"}，尚未登录或未连接。`,
      };
    }
    const dns = String(state.Self?.DNSName || "").replace(/\.$/, "");
    if (!dns) return { ok: false, error: "Tailscale 未返回本机 MagicDNS 名称，请检查 tailnet 与 HTTPS 设置。" };
    return { ok: true, dns, url: `https://${dns}`, state };
  } catch {
    return { ok: false, error: "无法解析 Tailscale 状态输出。" };
  }
}

function printQr(payload) {
  return new Promise((resolve) => {
    qrcode.generate(payload, { small: true }, (qr) => {
      console.log(qr);
      resolve();
    });
  });
}

function fmtTime(value) {
  if (!value) return "从未";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString("zh-CN", { hour12: false });
}

function httpsGetToIp(hostname, ip, pathname) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: ip,
      port: 443,
      servername: hostname,
      path: pathname,
      method: "GET",
      headers: { host: hostname, accept: "application/json" },
      timeout: 8_000,
    }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode || 0));
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end();
  });
}

async function verifyPublic(url) {
  try {
    const response = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(6_000) });
    if (response.ok) return true;
  } catch {
    /* local DNS may not resolve MagicDNS names; try public DoH below */
  }
  try {
    const parsed = new URL(url);
    // DNSPod's public DoH resolves Funnel *.ts.net names reliably. Some home
    // routers return a cached NXDOMAIN for them even while the public entry
    // and certificate are healthy; this verifies the actual public endpoint.
    const response = await fetch(
      `https://doh.pub/dns-query?name=${encodeURIComponent(parsed.hostname)}&type=A`,
      { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(8_000) },
    );
    const json = await response.json();
    const ips = (json.Answer || [])
      .filter((answer) => answer.type === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(answer.data))
      .map((answer) => answer.data);
    for (const ip of ips) {
      try {
        if (await httpsGetToIp(parsed.hostname, ip, "/healthz") === 200) return true;
      } catch {
        /* try next public address */
      }
    }
  } catch {
    /* fall through to unreachable */
  }
  return false;
}

function printHelp() {
  console.log([
    "Witness Remote 管理工具",
    "",
    "用法：witness-remote <command>",
    "",
    "  setup        配置电脑端 Tailscale Funnel（需要 Tailscale 已登录）",
    "  pair         生成一次性配对二维码和配对码（5 分钟有效）",
    "  status       查看桥接、Funnel 地址和电脑端 Witness 状态",
    "  devices      查看已配对设备",
    "  revoke <id>  撤销设备授权",
    "  log [n]      查看最近的远程操作审计日志（默认 20 条）",
    "  off          暂停远程访问、断开手机连接并撤销 Funnel 映射",
    "  on           恢复远程访问（已配置公网地址时重新挂上 Funnel）",
    "  pair-cancel  作废当前未使用的配对码",
  ].join("\n"));
}

async function cmdSetup() {
  const status = await adminRequest("GET", "/admin/status");
  if (!status.enabled) {
    throw new Error("远程访问当前已关闭，请先运行 on。");
  }
  const ts = tailscaleState();
  if (!ts.ok) {
    throw new Error(
      `${ts.error}\n请先由你本人完成 Tailscale 登录：在终端运行 "${tailscalePath()}" up，按提示在浏览器授权。`,
    );
  }
  console.log(`电脑的 Tailscale 地址：${ts.url}`);
  console.log(`正在将本机 127.0.0.1:${status.publicPort} 映射到 Funnel 的 443 端口…`);
  const funnel = tailscale(["funnel", "--bg", "--yes", String(status.publicPort)], 60_000);
  if (!funnel.ok) {
    const details = `${funnel.stderr}\n${funnel.stdout}`.trim();
    throw new Error(
      `tailscale funnel 配置失败：\n${details}\n` +
        "请确认 tailnet 已开启 HTTPS Certificates 与 Funnel 权限（Tailscale 管理后台 → DNS / Access Controls）。",
    );
  }
  if (funnel.stdout.trim()) console.log(funnel.stdout.trim());
  if (funnel.stderr.trim()) console.error(funnel.stderr.trim());
  const saved = await adminRequest("POST", "/admin/config", { publicUrl: ts.url });
  console.log(`公网入口：${saved.publicUrl}`);

  let reachable = false;
  for (let i = 0; i < 8; i++) {
    if (await verifyPublic(saved.publicUrl)) {
      reachable = true;
      break;
    }
    /* certificate/DNS may still be provisioning */
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  if (reachable) {
    console.log("Funnel 公网入口已验证可用。下一步运行 witness-remote pair。");
  } else {
    console.log("配置已保存，但公网入口暂时未通过健康检查。稍后运行 status 检查，或查看 tailscale funnel status。");
  }
}

async function cmdPair() {
  const created = await adminRequest("POST", "/admin/pair/new", {});
  const expires = new Date(created.expiresAt).toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  console.log(`公网地址：${created.url}`);
  console.log(`配对码：${created.code}`);
  console.log(`有效期至：${expires}（仅可使用一次）`);
  console.log("在手机 APK 的配对页面扫描下面的二维码，或粘贴配对链接：");
  console.log("");
  await printQr(created.payload);
  console.log("配对链接（敏感，过期即失效）：");
  console.log(created.payload);
}

async function cmdStatus() {
  const status = await adminRequest("GET", "/admin/status");
  console.log(`远程访问：${status.enabled ? "已开启" : "已关闭"}`);
  console.log(`Witness 本地服务：${status.serverReady ? "已连接" : "正在启动或已断开"}`);
  console.log(`公网地址：${status.publicUrl || "尚未配置（运行 setup）"}`);
  console.log(`本机端口：公网桥接 ${status.publicPort || "-"} / 管理 ${status.adminPort || "-"}`);
  console.log(`配对码：${status.pairingActive ? `有效至 ${fmtTime(status.pairingExpiresAt)}` : "无"}`);
  console.log(`已配对设备：${status.devices.length}`);
  for (const device of status.devices) {
    console.log(`  ${device.id}  ${device.name}  最近使用 ${fmtTime(device.lastSeenAt)}`);
  }
}

async function cmdDevices() {
  const status = await adminRequest("GET", "/admin/status");
  if (!status.devices.length) {
    console.log("还没有已配对的设备。运行 witness-remote pair 生成配对码。");
    return;
  }
  for (const device of status.devices) {
    console.log(`${device.id}  ${device.name}  配对于 ${fmtTime(device.createdAt)}  最近使用 ${fmtTime(device.lastSeenAt)}`);
  }
}

async function cmdRevoke(id) {
  if (!id) throw new Error("用法：witness-remote revoke <设备ID>（先用 devices 查看）");
  await adminRequest("POST", "/admin/devices/revoke", { id });
  console.log(`已撤销 ${id}，该设备的连接已断开，令牌失效。`);
}

function cmdLog(countRaw) {
  const count = Math.min(200, Math.max(1, Number(countRaw) || 20));
  const auditPath = path.join(dataDir(), "remote-audit.jsonl");
  let lines;
  try {
    lines = fs.readFileSync(auditPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
  } catch {
    console.log("暂无审计记录。");
    return;
  }
  for (const line of lines.slice(-count)) {
    try {
      const entry = JSON.parse(line);
      const { at, action, ...rest } = entry;
      console.log(`${fmtTime(at)}  ${action}${Object.keys(rest).length ? "  " + JSON.stringify(rest) : ""}`);
    } catch {
      console.log(line);
    }
  }
}

async function main() {
  const [command = "help", arg] = process.argv.slice(2);
  switch (command) {
    case "help":
    case "--help":
    case "-h":
      printHelp();
      break;
    case "setup":
      await cmdSetup();
      break;
    case "pair":
      await cmdPair();
      break;
    case "status":
      await cmdStatus();
      break;
    case "devices":
      await cmdDevices();
      break;
    case "revoke":
      await cmdRevoke(arg);
      break;
    case "log":
      cmdLog(arg);
      break;
    case "on": {
      const result = await adminRequest("POST", "/admin/power", { enabled: true });
      console.log(result.enabled ? "远程访问已恢复。" : "远程访问未开启。");
      break;
    }
    case "off": {
      await adminRequest("POST", "/admin/power", { enabled: false });
      console.log("远程访问已关闭，手机连接已断开，监听端口已隔离，Funnel 映射已撤销。");
      break;
    }
    case "pair-cancel":
      await adminRequest("POST", "/admin/pair/cancel", {});
      console.log("当前配对码已作废。");
      break;
    default:
      console.error(`未知命令：${command}`);
      printHelp();
      process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
