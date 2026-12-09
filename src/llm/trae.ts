/**
 * Trae (CN) chat adapter: speaks the SOLO `llm_utils_chat` protocol that
 * the Trae desktop client itself uses, authenticated by the local Trae
 * login JWT (plugin auth file). Request bodies are translated from the
 * OpenAI shape (content blocks, function_call, stringified tool schemas);
 * responses are OpenAI-shaped SSE chunks, mapped back to LLMChunk deltas.
 * Modeled on the wire behavior of DSH's dsh-connect-trae plugin.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cpus, homedir, hostname, release } from "node:os";
import { dirname, join } from "node:path";
import type { Config, Message, ToolDef } from "../core/types.js";
import { DeepSeekAdapter, type LLMChunk, type LLMDone } from "./deepseek.js";

function readJsonRecord(path: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const ICUBE_DC_PREFIX = "iCubeAuthInfo://icube-dc:";

/**
 * Stable Trae request identity, read from the local Trae installs the same
 * way the desktop client derives it: desktop storage.json first
 * (telemetry.machineId + device-center entry), CLI home (~/.trae-cn
 * argv.json crash-reporter-id) as fallback. Never fabricated per-request.
 */
export function traeIdentityHeaders(): Record<string, string> {
  const home = homedir();
  const appDataRoots = [
    process.env.APPDATA ?? "",
    join(home, "AppData", "Roaming"),
  ].filter(Boolean);
  let machineId: string | undefined;
  let deviceId: string | undefined;
  let appVersion: string | undefined;
  let buildVersion: string | undefined;

  for (const root of appDataRoots) {
    for (const appName of ["Trae CN", "Trae"]) {
      const storagePath = join(root, appName, "User", "globalStorage", "storage.json");
      if (!existsSync(storagePath)) continue;
      const storage = readJsonRecord(storagePath);
      if (!storage) continue;
      const appRoot = dirname(dirname(dirname(storagePath)));
      const machineFile = (() => {
        try {
          return readFileSync(join(appRoot, "machineid"), "utf8").trim() || undefined;
        } catch {
          return undefined;
        }
      })();
      machineId =
        (typeof storage["telemetry.machineId"] === "string" && storage["telemetry.machineId"]) ||
        machineFile;
      const entries = Object.keys(storage)
        .filter((k) => k.startsWith(ICUBE_DC_PREFIX))
        .map((k) => k.slice(ICUBE_DC_PREFIX.length))
        .filter(Boolean);
      const numeric = entries.filter((s) => /^\d+$/.test(s));
      deviceId =
        (numeric.length === 1 ? numeric[0] : entries.length === 1 ? entries[0] : undefined) ??
        (typeof storage["telemetry.devDeviceId"] === "string" && storage["telemetry.devDeviceId"]
          ? (storage["telemetry.devDeviceId"] as string)
          : undefined);
      buildVersion =
        typeof storage["iCubeLastVersion"] === "string" && storage["iCubeLastVersion"]
          ? (storage["iCubeLastVersion"] as string)
          : undefined;
      if (machineId) break;
    }
    if (machineId) break;
  }

  if (!machineId) {
    // CLI-only identity (mirrors traecli's own derivation).
    const cliHome = join(home, ".trae-cn");
    const argv = readJsonRecord(join(cliHome, "argv.json"));
    const crashId =
      typeof argv?.["crash-reporter-id"] === "string" && argv["crash-reporter-id"]
        ? (argv["crash-reporter-id"] as string)
        : undefined;
    const host = hostname() || "unknown-host";
    const user = process.env.USERNAME || process.env.USER || "unknown-user";
    deviceId =
      crashId ??
      createHash("sha256").update(`trae-cli\0${host}\0${user}`).digest("hex").slice(0, 32);
    machineId = createHash("sha256")
      .update(`trae-cli-machine\0${deviceId}\0${host}`)
      .digest("hex");
    const version = readJsonRecord(join(cliHome, "builtin", "ide_version.json"));
    appVersion =
      typeof version?.["version"] === "string" && version["version"]
        ? (version["version"] as string)
        : undefined;
  } else if (!deviceId) {
    deviceId = createHash("sha256").update(machineId).digest("hex").slice(0, 32);
  }

  // Desktop app version comes from the install's product.json when present.
  if (!appVersion && process.platform === "win32") {
    const localRoots = [process.env.LOCALAPPDATA ?? "", join(home, "AppData", "Local")].filter(
      Boolean,
    );
    for (const root of localRoots) {
      for (const appName of ["Trae CN", "Trae"]) {
        const product = readJsonRecord(
          join(root, "Programs", appName, "resources", "app", "product.json"),
        );
        if (typeof product?.["appVersion"] === "string" && product["appVersion"]) {
          appVersion = product["appVersion"] as string;
          break;
        }
      }
      if (appVersion) break;
    }
  }

  // Version-code headers: purely numeric build string, else the client
  // fallback constant (the gateway gates on its presence/format).
  const versionCode =
    buildVersion && /^\d+$/.test(buildVersion.trim())
      ? buildVersion.trim()
      : "20260716";
  const deviceCpu = cpus()[0]?.model.split(" ")[0];
  const osVersion = `${process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : process.platform} ${release()}`;

  return {
    "x-machine-id": machineId,
    "x-device-id": deviceId ?? "",
    "x-device-type": process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : process.platform,
    ...(deviceCpu ? { "x-device-cpu": deviceCpu } : {}),
    "x-os-version": osVersion,
    ...(appVersion
      ? { "x-app-version": appVersion, "x-ide-version": appVersion }
      : {}),
    "x-app-version-code": versionCode,
    "x-ide-version-code": versionCode,
    "x-ide-version-type": "stable",
  };
}

function toWireMessages(messages: Message[]): Record<string, unknown>[] {
  return messages.map((m) => {
    const out: Record<string, unknown> = { ...m };
    if (out["role"] === "developer") out["role"] = "system";
    const content = out["content"];
    if (typeof content === "string") {
      out["content"] = [{ type: "text", text: content }];
    } else if (Array.isArray(content)) {
      out["content"] = content.map((b) => {
        const block = b as Record<string, unknown>;
        return block["type"] === "text" && typeof block["text"] === "string"
          ? { type: "text", text: block["text"] }
          : b;
      });
    }
    if (out["role"] === "assistant" && Array.isArray(out["tool_calls"])) {
      out["tool_calls"] = (out["tool_calls"] as Array<Record<string, unknown>>).map((call) => {
        const next = { ...call };
        const fn = next["function"];
        if (typeof fn === "object" && fn !== null) {
          next["function_call"] = fn;
          delete next["function"];
        }
        return next;
      });
    }
    return out;
  });
}

export class TraeAdapter extends DeepSeekAdapter {
  constructor(cfg: Config) {
    super(cfg);
  }

  override async *stream(
    messages: Message[],
    tools: ToolDef[],
    signal: AbortSignal,
    overrides?: {
      thinking?: boolean;
      reasoningEffort?: "low" | "medium" | "high" | "max" | "none";
    },
  ): AsyncGenerator<LLMChunk, LLMDone, void> {
    const base = this.cfg.baseURL.replace(/\/+$/, "");
    const body: Record<string, unknown> = {
      messages: toWireMessages(messages),
      model: this.cfg.model,
      config_name: this.cfg.model,
      function: "solo_work_lite",
      stream: true,
      session_id: randomUUID(),
      ...(tools.length
        ? {
            tools: tools.map((t) => ({
              type: "function",
              function: {
                name: t.name,
                ...(t.description ? { description: t.description } : {}),
                parameters: JSON.stringify(t.parameters ?? {}),
              },
            })),
          }
        : {}),
      ...(overrides?.reasoningEffort
        ? { reasoning_effort: overrides.reasoningEffort }
        : {}),
    };

    const traceId = Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join("");
    const requestId = randomUUID();
    let uid = "";
    try {
      const part = this.cfg.apiKey.split(".")[1] ?? "";
      const claims = JSON.parse(
        Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
      ) as Record<string, unknown>;
      const nested = claims["data"];
      const merged =
        typeof nested === "object" && nested !== null
          ? { ...claims, ...(nested as Record<string, unknown>) }
          : claims;
      uid = String(merged["id"] ?? merged["sub"] ?? merged["user_id"] ?? "");
    } catch {
      uid = "";
    }
    const res = await fetch(`${base}/api/agent/v3/llm_utils_chat`, {
      method: "POST",
      headers: {
        // Trae CN gateway auth scheme (mirrors the desktop client's own
        // requests): Cloud-IDE-JWT bearer + ide token + channel headers.
        Authorization: `Cloud-IDE-JWT ${this.cfg.apiKey}`,
        "X-Ide-Token": this.cfg.apiKey,
        "X-Cloudide-Token": this.cfg.apiKey,
        ...(uid ? { "x-uid": uid } : {}),
        "x-request-id": requestId,
        "x-trae-request-id": requestId,
        "x-plugin-channel": "icube-ai",
        "x-app-id": "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
        "User-Agent": "Trae/1.0.0",
        "x-custom-trace-id": traceId,
        "x-flow-traceparent": `04-${traceId}-${traceId.slice(0, 16)}-01`,
        "request-traffic-type": "prod",
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...traeIdentityHeaders(),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok || !res.body) {
      const text = res.body ? (await res.text()).slice(0, 400) : "";
      throw new Error(`Trae llm_utils_chat HTTP ${res.status}: ${text}`);
    }

    let content = "";
    let reasoning = "";
    const toolMap = new Map<number, { id: string; name: string; arguments: string }>();
    let finishReason: string | null = null;
    let usage: LLMDone["usage"];

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const handleLine = (line: string): LLMChunk[] => {
      if (!line.startsWith("data:")) return [];
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") return [];
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return [];
      }
      const out: LLMChunk[] = [];
      if (typeof parsed["usage"] === "object" && parsed["usage"] !== null) {
        usage = parsed["usage"] as LLMDone["usage"];
      }
      const choices = Array.isArray(parsed["choices"]) ? parsed["choices"] : [];
      for (const raw of choices) {
        const choice = raw as Record<string, unknown>;
        const delta = (choice["delta"] ?? {}) as Record<string, unknown>;
        if (typeof delta["content"] === "string" && delta["content"]) {
          content += delta["content"];
          out.push({ type: "text", delta: delta["content"] });
        }
        if (typeof delta["reasoning_content"] === "string" && delta["reasoning_content"]) {
          reasoning += delta["reasoning_content"];
          out.push({ type: "reasoning", delta: delta["reasoning_content"] });
        }
        if (Array.isArray(delta["tool_calls"])) {
          for (const rawCall of delta["tool_calls"] as Array<Record<string, unknown>>) {
            const index = typeof rawCall["index"] === "number" ? rawCall["index"] : toolMap.size;
            const fn = (rawCall["function"] ?? {}) as Record<string, unknown>;
            const existing = toolMap.get(index) ?? { id: "", name: "", arguments: "" };
            if (typeof rawCall["id"] === "string") existing.id = rawCall["id"];
            if (typeof fn["name"] === "string") existing.name += fn["name"];
            if (typeof fn["arguments"] === "string") existing.arguments += fn["arguments"];
            toolMap.set(index, existing);
          }
        }
        if (typeof choice["finish_reason"] === "string") {
          finishReason = choice["finish_reason"];
        }
      }
      return out;
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        for (const chunk of handleLine(line)) yield chunk;
      }
    }
    if (buf.trim()) {
      for (const chunk of handleLine(buf.trim())) yield chunk;
    }

    const toolCalls = [...toolMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .filter((c) => c.name);
    return {
      content: content || null,
      reasoningContent: reasoning || undefined,
      toolCalls,
      finishReason,
      ...(usage ? { usage } : {}),
    };
  }
}
