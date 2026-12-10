#!/usr/bin/env node
/**
 * Witness × OpenCode plugin (MCP server, zero dependencies).
 *
 * Exposes three tools to any MCP client (Witness loads it after the
 * user installs it from the MCP panel into the workspace config):
 *
 *   opencode_status — resolve the opencode binary and report its version
 *   opencode_run    — start `opencode run <prompt>` as a background job
 *                     (returns immediately with a job id)
 *   opencode_job    — poll a job: status, elapsed, output tail
 *
 * Jobs are asynchronous because coding tasks run for minutes and MCP
 * clients typically cap a single request at ~60s. Poll opencode_job
 * until status is "done" or "error".
 *
 * Binary resolution: $OPENCODE_BIN wins; otherwise PATH lookup prefers
 * the real opencode.exe shipped in opencode-ai's bin (npm installs a
 * .cmd/.ps1 shim that Node cannot spawn directly on Windows).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const OUT_TAIL = 12_000;
const POLL_TAIL = 3_000;
const MAX_JOBS = 20;

let resolvedBin;
function resolveOpenCode() {
  if (resolvedBin !== undefined) return resolvedBin;
  const envBin = process.env.OPENCODE_BIN?.trim();
  if (envBin) {
    resolvedBin = envBin;
    return resolvedBin;
  }
  if (process.platform === "win32") {
    try {
      const out = spawnSync("where.exe", ["opencode"], { encoding: "utf8" }).stdout ?? "";
      for (const line of out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        if (/\.exe$/i.test(line) && existsSync(line)) {
          resolvedBin = line;
          return resolvedBin;
        }
        if (/\.cmd$/i.test(line)) {
          const exe = join(dirname(line), "node_modules", "opencode-ai", "bin", "opencode.exe");
          if (existsSync(exe)) {
            resolvedBin = exe;
            return resolvedBin;
          }
        }
      }
    } catch {
      /* fall through to bare name */
    }
  }
  resolvedBin = "opencode";
  return resolvedBin;
}

/** MSVCRT passthrough quoting for a cmd.exe command line. */
function quoteWinArg(s) {
  if (s === "") return '""';
  if (!/[\s"]/.test(s)) return s;
  return '"' + s.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/, "$1$1") + '"';
}

function spawnRun(exe, args, opts) {
  const base = { cwd: opts.cwd, env: process.env, windowsHide: true };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(exe)) {
    return spawn(
      "cmd.exe",
      ["/d", "/s", "/c", `"${[exe, ...args].map(quoteWinArg).join(" ")}"`],
      { ...base, windowsVerbatimArguments: true },
    );
  }
  return spawn(exe, args, base);
}

function tail(s, n) {
  return s.length > n ? `…（前 ${s.length - n} 字符略）\n${s.slice(-n)}` : s;
}

/* ---------------------------------------------------------------- */
/* Jobs                                                              */
/* ---------------------------------------------------------------- */

const jobs = new Map();
let jobSeq = 0;

function pruneJobs() {
  if (jobs.size <= MAX_JOBS) return;
  for (const [id, job] of jobs) {
    if (jobs.size <= MAX_JOBS) break;
    if (job.status !== "running") jobs.delete(id);
  }
}

function startJob(args) {
  const exe = resolveOpenCode();
  const child = spawnRun(exe, args.argv, { cwd: args.dir });
  const id = `oc-${Date.now()}-${++jobSeq}`;
  const job = {
    id,
    status: "running",
    startedAt: Date.now(),
    finishedAt: null,
    code: null,
    dir: args.dir ?? process.cwd(),
    prompt: args.prompt,
    stdout: "",
    stderr: "",
    child,
  };
  child.stdout?.on("data", (d) => {
    job.stdout = (job.stdout + d.toString()).slice(-512 * 1024);
  });
  child.stderr?.on("data", (d) => {
    job.stderr = (job.stderr + d.toString()).slice(-256 * 1024);
  });
  child.on("error", (err) => {
    job.status = "error";
    job.finishedAt = Date.now();
    job.error = `无法启动 ${exe}：${err.message}（确认已安装 opencode，或设 OPENCODE_BIN 指向其 exe）`;
  });
  child.on("close", (code) => {
    if (job.status === "running") {
      job.status = code === 0 ? "done" : "error";
      job.code = code;
      job.finishedAt = Date.now();
    }
  });
  jobs.set(id, job);
  pruneJobs();
  return job;
}

/* ---------------------------------------------------------------- */
/* Tools                                                             */
/* ---------------------------------------------------------------- */

const TOOLS = [
  {
    name: "opencode_status",
    description:
      "检查本机 OpenCode 是否可用：解析 opencode 可执行文件并返回其版本。开始用 opencode_run 前可先调用确认环境。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "opencode_run",
    description:
      "在后台启动一个 OpenCode 编码任务（opencode run），立即返回 job id，不等待完成。" +
      "用 opencode_job 轮询直到 status=done/error 后读取输出。适合把某个子任务交给 OpenCode 独立完成" +
      "（写代码、修 bug、跑测试）。auto=true 时自动批准 OpenCode 内部的权限请求（危险：等同无人看守执行），" +
      "默认 false。dir 缺省为 MCP 服务器的工作目录（即 Witness 会话工作区）。",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "给 OpenCode 的任务描述" },
        model: { type: "string", description: "可选，格式 provider/model，如 anthropic/claude-sonnet-4-5" },
        agent: { type: "string", description: "可选，OpenCode agent 名（默认构建 agent）" },
        dir: { type: "string", description: "可选，工作目录（缺省为当前工作区）" },
        title: { type: "string", description: "可选，会话标题" },
        files: {
          type: "array",
          items: { type: "string" },
          description: "可选，附加给任务的文件路径（可多个）",
        },
        variant: { type: "string", description: "可选，模型变体（推理强度语义，如 high/max/minimal）" },
        session: { type: "string", description: "可选，继续指定 opencode 会话 id" },
        continueLast: { type: "boolean", description: "继续最近一次 opencode 会话" },
        fork: { type: "boolean", description: "继续前先分叉（需 session 或 continueLast）" },
        auto: { type: "boolean", description: "自动批准权限请求（危险，默认 false）" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "opencode_job",
    description:
      "查询 opencode_run 启动的任务：运行中返回状态与最新输出片段，结束后返回完整输出尾段与退出码。",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "opencode_run 返回的 job id" },
      },
      required: ["jobId"],
      additionalProperties: false,
    },
  },
];

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

async function runVersionProbe() {
  const exe = resolveOpenCode();
  return await new Promise((resolve) => {
    const child = spawnRun(exe, ["--version"], {});
    let out = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolve({ exe, version: null, error: "超时（15s）" });
    }, 15_000);
    child.stdout?.on("data", (d) => { out += d.toString(); });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exe, version: null, error: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exe, version: code === 0 ? out.trim() : null, error: code === 0 ? null : `exit ${code}` });
    });
  });
}

async function callTool(name, args) {
  if (name === "opencode_status") {
    const { exe, version, error } = await runVersionProbe();
    if (version) return textResult(`opencode 可用\n路径：${exe}\n版本：${version}`);
    return textResult(
      `未找到可用的 opencode（解析路径：${exe}，错误：${error ?? "未知"}）。` +
        `请先安装 OpenCode（npm i -g opencode-ai 或参考 https://opencode.ai），` +
        `或设置环境变量 OPENCODE_BIN 指向 opencode.exe 的完整路径。`,
      true,
    );
  }

  if (name === "opencode_run") {
    const prompt = typeof args?.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) return textResult("prompt 不能为空", true);
    const argv = ["run", prompt];
    if (typeof args.model === "string" && args.model) argv.push("--model", args.model);
    if (typeof args.agent === "string" && args.agent) argv.push("--agent", args.agent);
    if (typeof args.title === "string" && args.title) argv.push("--title", args.title);
    if (typeof args.variant === "string" && args.variant) argv.push("--variant", args.variant);
    if (Array.isArray(args.files)) {
      for (const f of args.files) {
        if (typeof f === "string" && f) argv.push("--file", f);
      }
    }
    if (typeof args.session === "string" && args.session) argv.push("--session", args.session);
    if (args.continueLast === true) argv.push("--continue");
    if (args.fork === true && (args.session || args.continueLast === true)) argv.push("--fork");
    if (args.auto === true) argv.push("--auto");
    const dir = typeof args.dir === "string" && args.dir ? args.dir : undefined;
    const job = startJob({ argv, dir, prompt });
    return textResult(
      `已在后台启动 OpenCode 任务 ${job.id}\n工作目录：${job.dir}\n` +
        `用 opencode_job({jobId:"${job.id}"}) 轮询结果（任务通常需要数十秒到数分钟）。`,
    );
  }

  if (name === "opencode_job") {
    const jobId = typeof args?.jobId === "string" ? args.jobId : "";
    const job = jobs.get(jobId);
    if (!job) {
      const known = [...jobs.keys()].join(", ") || "（无）";
      return textResult(`未知 jobId：${jobId}。当前任务：${known}`, true);
    }
    const elapsed = Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000);
    if (job.status === "running") {
      return textResult(
        `任务 ${job.id}：running（已运行 ${elapsed}s）\n任务：${job.prompt}\n--- 输出（最新） ---\n${tail(job.stdout, POLL_TAIL) || "（暂无输出）"}`,
      );
    }
    const head =
      job.status === "done"
        ? `任务 ${job.id}：done（退出码 ${job.code}，耗时 ${elapsed}s）`
        : `任务 ${job.id}：error（退出码 ${job.code ?? "?"}，耗时 ${elapsed}s）${job.error ? `\n${job.error}` : ""}`;
    const body = tail(job.stdout, OUT_TAIL);
    const errTail = job.stderr.trim() ? `\n--- stderr（尾部） ---\n${tail(job.stderr, 3000)}` : "";
    return textResult(`${head}\n任务：${job.prompt}\n--- 输出 ---\n${body || "（无输出）"}${errTail}`, job.status !== "done");
  }

  return textResult(`未知工具：${name}`, true);
}

/* ---------------------------------------------------------------- */
/* JSON-RPC loop (stdio, newline-delimited)                          */
/* ---------------------------------------------------------------- */

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  const id = msg.id;
  const isRequest = id !== undefined && id !== null;
  try {
    switch (msg.method) {
      case "initialize":
        if (isRequest) {
          send({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "witness-opencode", version: "0.1.0" },
            },
          });
        }
        break;
      case "notifications/initialized":
      case "notifications/cancelled":
        break;
      case "ping":
        if (isRequest) send({ jsonrpc: "2.0", id, result: {} });
        break;
      case "tools/list":
        if (isRequest) send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
        break;
      case "tools/call": {
        const params = msg.params ?? {};
        const result = await callTool(params.name, params.arguments ?? {});
        if (isRequest) send({ jsonrpc: "2.0", id, result });
        break;
      }
      default:
        if (isRequest) {
          send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
        }
    }
  } catch (err) {
    if (isRequest) {
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(err?.message ?? err) } });
    }
  }
});
