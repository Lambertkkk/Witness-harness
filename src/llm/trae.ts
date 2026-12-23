/**
 * Trae (CN) chat adapter: speaks the SOLO `llm_utils_chat` protocol that
 * the Trae desktop client itself uses, authenticated by the local Trae
 * login JWT (plugin auth file). Request bodies are translated from the
 * OpenAI shape (content blocks, function_call, stringified tool schemas);
 * responses are OpenAI-shaped SSE chunks, mapped back to LLMChunk deltas.
 * Modeled on the wire behavior of DSH's dsh-connect-trae plugin.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, homedir, hostname, release } from "node:os";
import { dirname, join } from "node:path";
import type { Config, Message, ToolDef } from "../core/types.js";
import {
  DeepSeekAdapter,
  imageOmittedPlaceholder,
  type LLMChunk,
  type LLMDone,
} from "./deepseek.js";
import {
  isRetryableHttpStatus,
  isRetryableTransportError,
  parseRetryAfterMs,
  isBillingError,
  retryDelayMs,
  sleepRetryDelay,
} from "./retry.js";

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
 * UI effort → Trae wire level names (mirrors DSH's WIRE_EFFORT_MAP;
 * measured published levels are light/high/extra_high — "max" is not
 * published yet, so 极高 maps to extra_high, the strongest tier).
 */
const TRAE_EFFORT_MAP: Record<string, string> = {
  low: "light",
  medium: "medium",
  high: "high",
  max: "extra_high",
};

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

function toWireMessages(
  messages: Message[],
  supportsImages?: boolean,
): Record<string, unknown>[] {
  // Whitelist-rebuild each message for the SOLO proto shape: internal
  // flat tool_calls ({id,name,arguments}) become function_call nests,
  // and reasoning_content (a DeepSeek-wire requirement) is dropped —
  // forwarding either verbatim fails the gateway's Messages field
  // parse (rpc code 7) on any multi-turn tool conversation.
  return messages.map((m) => {
    const role = (m.role as string) === "developer" ? "system" : m.role;
    const blocks =
      typeof m.content === "string" || m.content === null || m.content === undefined
        ? [{ type: "text", text: m.content ?? "" }]
        : m.content.map((b) => {
            if (b.type === "image") {
              // Live-probed 2026-12-11 against the CN gateway
              // (Doubao-Seed-2.1-Pro, every SOLO function): llm_utils_chat
              // param-invalidates (4001) inline data URIs in ANY shape —
              // our internal {type:"image",data,mimeType} block, nested
              // or flat image_url, Anthropic source blocks. A remote URL
              // passes validation (the downstream Ark then tries to
              // download it), i.e. the IDE uploads to TOS first and sends
              // URLs — a pipeline DSH's plugin also leaves unimplemented.
              // Until that exists here, images degrade to DSH's text
              // placeholder (the same degradation its host applies when
              // a request's image budget is exceeded) so a screenshot in
              // history can never brick every later turn with 4001.
              void supportsImages;
              return { type: "text", text: imageOmittedPlaceholder(b.data) };
            }
            return b;
          });
    const out: Record<string, unknown> = { role, content: blocks };
    if (role === "tool") {
      out["tool_call_id"] = (m as { tool_call_id?: string }).tool_call_id;
    }
    if (role === "assistant") {
      const tcs = (
        m as { tool_calls?: Array<{ id: string; name: string; arguments: string }> }
      ).tool_calls;
      if (tcs?.length) {
        out["tool_calls"] = tcs.map((tc) => ({
          id: tc.id,
          type: "function",
          function_call: { name: tc.name, arguments: tc.arguments },
        }));
      }
    }
    return out;
  });
}

export interface TraeCredentialSource {
  refreshToken?: string;
  /** DSH own-auth file to persist rotated tokens into (credentials[]). */
  authFile?: string;
  credentialIndex?: number;
  host?: string;
  edition?: string;
  userId?: string;
}

const TRAE_DESKTOP_CLIENT_ID = "ono9krqynydwx5";
const TRAE_SOLO_CLIENT_ID = "en1oxy7wnw8j9n";

/** `<model>:<wire effort>` keys the gateway rejected with 4001.
 *  Module-level (like DSH's per-model memory) so a fresh adapter on
 *  the next turn doesn't re-send a level the gateway already refused. */
const droppedEfforts = new Set<string>();
/** Models whose gateway rejected image_url parts despite the
 *  multimodal flag (DSH: the flag is advisory, not a contract) —
 *  degradate to placeholder text for the rest of the process. */
const textOnlyModels = new Set<string>();

export class TraeAdapter extends DeepSeekAdapter {
  private accessToken: string;
  private refreshAttempted = false;

  constructor(
    cfg: Config,
    private source: TraeCredentialSource = {},
  ) {
    super(cfg);
    this.accessToken = cfg.apiKey;
  }

  private tokenExpMs(): number | undefined {
    try {
      const part = this.accessToken.split(".")[1] ?? "";
      const claims = JSON.parse(
        Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
      ) as Record<string, unknown>;
      const exp = claims["exp"];
      return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : undefined;
    } catch {
      return undefined;
    }
  }

  private persistTraeCredential(refreshToken?: string, expiresAtMs?: number): void {
    const { authFile, credentialIndex } = this.source;
    if (!authFile || credentialIndex === undefined) return;
    try {
      const doc = JSON.parse(readFileSync(authFile, "utf8")) as Record<string, unknown>;
      const arr = doc["credentials"];
      if (!Array.isArray(arr)) return;
      const rec = arr[credentialIndex] as Record<string, unknown> | undefined;
      if (!rec || typeof rec !== "object") return;
      rec["accessToken"] = this.accessToken;
      if (refreshToken) rec["refreshToken"] = refreshToken;
      if (expiresAtMs !== undefined) rec["expiresAtMs"] = expiresAtMs;
      writeFileSync(authFile, JSON.stringify(doc, null, 2) + "\n", "utf8");
    } catch {
      /* persistence is best-effort */
    }
  }

  /**
   * Exchange the refresh token for a fresh access token (legacy contract:
   * no device proof — the fallback DSH keeps for installs without a
   * device keypair, verified to answer 200 per edition ClientID).
   */
  private async refreshTraeToken(): Promise<boolean> {
    if (!this.source.refreshToken) return false;
    const host = (this.source.host || "https://api.trae.cn").replace(/\/+$/, "");
    const edition = this.source.edition ?? "";
    const clientId =
      edition === "solo" || edition === "solo-sg"
        ? TRAE_SOLO_CLIENT_ID
        : TRAE_DESKTOP_CLIENT_ID;
    try {
      const res = await fetch(`${host}/cloudide/api/v3/trae/oauth/ExchangeToken`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ClientID: clientId,
          ClientSecret: "-",
          RefreshToken: this.source.refreshToken,
          UserID: this.source.userId ?? "",
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return false;
      const payload = (await res.json()) as Record<string, unknown>;
      const result = (payload["Result"] ?? payload) as Record<string, unknown>;
      const token = typeof result["Token"] === "string" ? result["Token"] : "";
      if (!token) return false;
      this.accessToken = token;
      const newRefresh =
        typeof result["RefreshToken"] === "string" && result["RefreshToken"]
          ? (result["RefreshToken"] as string)
          : undefined;
      if (newRefresh) this.source.refreshToken = newRefresh;
      const expiry = result["TokenExpireAt"];
      const expiresAtMs =
        typeof expiry === "number"
          ? expiry > 1e11
            ? expiry
            : expiry * 1000
          : typeof expiry === "string"
            ? Date.parse(expiry)
            : NaN;
      this.persistTraeCredential(
        newRefresh,
        Number.isFinite(expiresAtMs) ? expiresAtMs : undefined,
      );
      return true;
    } catch {
      return false;
    }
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
      messages: toWireMessages(
        messages,
        textOnlyModels.has(this.cfg.model) ? false : this.cfg.supportsImages,
      ),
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
      // Trae's wire vocabulary is its own (verified in DSH's plugin:
      // low→light, high→high, xhigh→extra_high; "max" is not yet a
      // published level, so the UI's 极高 maps to extra_high, the
      // strongest published tier — sending raw "low"/"max" made the
      // gateway silently fall back to its default). Levels a given
      // model doesn't publish are rejected with 4001, so the attempt
      // loop below drops the field once and remembers per model.
      ...(overrides?.reasoningEffort &&
      overrides.reasoningEffort !== "none" &&
      !droppedEfforts.has(
        `${this.cfg.model}:${TRAE_EFFORT_MAP[overrides.reasoningEffort] ?? overrides.reasoningEffort}`,
      )
        ? {
            reasoning_effort:
              TRAE_EFFORT_MAP[overrides.reasoningEffort] ??
              overrides.reasoningEffort,
          }
        : {}),
    };

    const traceId = Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join("");
    const requestId = randomUUID();
    // Proactive renewal when the access token is about to expire.
    if (this.source.refreshToken) {
      const expMs = this.tokenExpMs();
      if (expMs === undefined || expMs <= Date.now() + 60_000) {
        this.refreshAttempted = true;
        await this.refreshTraeToken();
      }
    }
    let uid = "";
    try {
      const part = this.accessToken.split(".")[1] ?? "";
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
    const identity = traeIdentityHeaders();
    // Built per attempt so a refreshed access token is picked up.
    const makeHeaders = (): Record<string, string> => ({
      // Trae CN gateway auth scheme (mirrors the desktop client's own
      // requests): Cloud-IDE-JWT bearer + ide token + channel headers.
      Authorization: `Cloud-IDE-JWT ${this.accessToken}`,
      "X-Ide-Token": this.accessToken,
      "X-Cloudide-Token": this.accessToken,
      ...(uid ? { "x-uid": uid } : {}),
      "x-request-id": requestId,
      "x-trae-request-id": requestId,
      "x-plugin-channel": "icube-ai",
      "x-app-id": "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
      "User-Agent": identity["x-app-version"]
        ? `Trae/${identity["x-app-version"]}`
        : "Trae/1.0.0",
      "x-custom-trace-id": traceId,
      "x-flow-traceparent": `04-${traceId}-${traceId.slice(0, 16)}-01`,
      "request-traffic-type": "prod",
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...identity,
    });
    // The gateway speaks named SSE events, not OpenAI chunks:
    // metadata/timing_cost (diagnostics), output {response,
    // reasoning_content, tool_calls}, token_usage, error {code,message}
    // (HTTP 200 with an in-stream failure — e.g. 4001 for a model that
    // is not callable under the asked function), and done
    // {finish_reason}. attemptStream parses that shape (with the old
    // OpenAI choices shape as a fallback) and tags failures that happen
    // before the first real delta as PreStreamError so the caller can
    // retry under the next SOLO function without duplicating output.
    class PreStreamError extends Error {}
    const attemptStream = async function* (
      res: Response,
    ): AsyncGenerator<LLMChunk, LLMDone, void> {
      let content = "";
      let reasoning = "";
      const toolMap = new Map<number, { id: string; name: string; arguments: string }>();
      let finishReason: string | null = null;
      let usage: LLMDone["usage"];
      let streamError: string | undefined;
      let started = false;
      const pending: LLMChunk[] = [];

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let currentEvent = "";
      const handleLine = (line: string): LLMChunk[] => {
        if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
          return [];
        }
        if (!line.startsWith("data:")) return [];
        const data = line.slice(5).trim();
        const ev = currentEvent;
        currentEvent = "";
        if (!data || data === "[DONE]") return [];
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          return [];
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return []; // progress_notice and friends carry bare strings
        }
        const rec = parsed as Record<string, unknown>;
        const code =
          typeof rec["code"] === "number"
            ? rec["code"]
            : typeof rec["code"] === "string" && /^\d+$/.test(rec["code"])
              ? Number(rec["code"])
              : undefined;
        if (ev === "error" || (code !== undefined && code >= 4000)) {
          streamError = `Trae ${code ?? ""}: ${String(rec["message"] ?? "stream error")}`.trim();
          return [];
        }
        if (ev === "token_usage") {
          usage = {
            prompt_tokens: typeof rec["prompt_tokens"] === "number" ? rec["prompt_tokens"] : 0,
            completion_tokens:
              typeof rec["completion_tokens"] === "number" ? rec["completion_tokens"] : 0,
            prompt_tokens_details: {
              cached_tokens:
                typeof (rec["prompt_tokens_details"] as Record<string, unknown> | undefined)?.[
                  "cached_tokens"
                ] === "number"
                  ? ((rec["prompt_tokens_details"] as Record<string, unknown>)[
                      "cached_tokens"
                    ] as number)
                  : 0,
            },
          } as LLMDone["usage"];
          return [];
        }
        if (
          ev === "done" ||
          (typeof rec["finish_reason"] === "string" && rec["response"] === undefined)
        ) {
          if (typeof rec["finish_reason"] === "string") {
            finishReason = rec["finish_reason"];
          }
          return [];
        }
        const out: LLMChunk[] = [];
        if (
          ev === "output" ||
          rec["response"] !== undefined ||
          rec["reasoning_content"] !== undefined
        ) {
          if (typeof rec["response"] === "string" && rec["response"]) {
            content += rec["response"];
            out.push({ type: "text", delta: rec["response"] });
          }
          if (
            typeof rec["reasoning_content"] === "string" &&
            rec["reasoning_content"]
          ) {
            reasoning += rec["reasoning_content"];
            out.push({ type: "reasoning", delta: rec["reasoning_content"] });
          }
          if (Array.isArray(rec["tool_calls"])) {
            for (const rawCall of rec["tool_calls"] as Array<Record<string, unknown>>) {
              const index =
                typeof rawCall["index"] === "number" ? rawCall["index"] : toolMap.size;
              const fn = ((rawCall["function_call"] ??
                rawCall["function"] ??
                {}) as Record<string, unknown>);
              const existing = toolMap.get(index) ?? { id: "", name: "", arguments: "" };
              if (typeof rawCall["id"] === "string") existing.id = rawCall["id"];
              if (typeof fn["name"] === "string" && fn["name"]) existing.name = fn["name"];
              if (typeof fn["arguments"] === "string") existing.arguments += fn["arguments"];
              toolMap.set(index, existing);
            }
          }
          return out;
        }
        // Legacy OpenAI-shaped chunk fallback.
        if (typeof rec["usage"] === "object" && rec["usage"] !== null) {
          usage = rec["usage"] as LLMDone["usage"];
        }
        const choices = Array.isArray(rec["choices"]) ? rec["choices"] : [];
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
              const index =
                typeof rawCall["index"] === "number" ? rawCall["index"] : toolMap.size;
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

      const drainLines = (flush: boolean): void => {
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          pending.push(...handleLine(line));
          if (streamError && !started) return;
        }
        if (flush && buf.trim()) {
          pending.push(...handleLine(buf.trim()));
          buf = "";
        }
      };

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          drainLines(false);
          if (streamError && !started) {
            await reader.cancel().catch(() => {});
            throw new PreStreamError(streamError);
          }
          if (pending.length) {
            started = true;
            yield pending.splice(0, pending.length)[0]!;
            // Flush the rest individually below via the queue loop.
            for (const c of pending.splice(0, pending.length)) yield c;
          }
        }
        drainLines(true);
        if (streamError && !started) throw new PreStreamError(streamError);
        if (pending.length) {
          started = true;
          for (const c of pending.splice(0, pending.length)) yield c;
        }
      } finally {
        reader.releaseLock();
      }
      if (streamError) throw new Error(streamError);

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
    };

    // A model may only be callable under one SOLO function (lite vs
    // remote rosters differ); a pre-stream rejection (HTTP error or an
    // in-stream SSE error before any delta) is safe to retry under the
    // next function — nothing was generated or billed. A 401 first
    // triggers one token refresh and retries the same function.
    const functions = ["solo_work_lite", "solo_work_remote"];
    // DSH solo-bridge fallback: a level this model doesn't publish is
    // rejected pre-stream (4001). Drop the field, remember it per
    // model, and retry the SAME function once before falling back.
    const wireEffortKey = body["reasoning_effort"]
      ? `${this.cfg.model}:${String(body["reasoning_effort"])}`
      : null;
    const dropReasoning = (): boolean => {
      if (!body["reasoning_effort"]) return false;
      if (wireEffortKey) droppedEfforts.add(wireEffortKey);
      delete body["reasoning_effort"];
      return true;
    };
    // Second degradation layer (after reasoning): a model flagged
    // multimodal that still rejects image_url parts with 4001 gets
    // placeholder text instead, so one bad turn can't brick the
    // whole session history that replays the image every round.
    const dropImages = (): boolean => {
      const msgs = body["messages"];
      if (!Array.isArray(msgs)) return false;
      let changed = false;
      for (const m of msgs as Array<Record<string, unknown>>) {
        const content = m?.["content"];
        if (!Array.isArray(content)) continue;
        m["content"] = content.map((part: unknown) => {
          const rec = part as Record<string, unknown> | null;
          if (rec?.["type"] === "image_url") {
            changed = true;
            const urlRec = rec["image_url"] as Record<string, unknown> | undefined;
            const url = typeof urlRec?.["url"] === "string" ? urlRec["url"] : "";
            return { type: "text", text: imageOmittedPlaceholder(url.split(",").at(-1) ?? "") };
          }
          if (rec?.["type"] === "image") {
            changed = true;
            return {
              type: "text",
              text: imageOmittedPlaceholder(typeof rec["data"] === "string" ? rec["data"] : ""),
            };
          }
          return part;
        });
      }
      if (changed) textOnlyModels.add(this.cfg.model);
      return changed;
    };
    let lastStatus = 0;
    let lastText = "";
    let lastTransport: unknown;
    // Undici fetch failures hide the root cause in err.cause
    // (ECONNRESET/ENOTFOUND/…); surface it or "fetch failed" is all
    // anyone ever sees. Retried below before giving up on a function.
    const describeTransport = (err: unknown): string => {
      if (!(err instanceof Error)) return String(err).slice(0, 200);
      const cause = (err as { cause?: unknown }).cause;
      if (cause instanceof Error) {
        const code = (cause as { code?: unknown }).code;
        return `${err.message} (${typeof code === "string" ? code + ": " : ""}${cause.message})`;
      }
      return err.message;
    };
    let transportRetries = 0;
    let httpRetries = 0;
    let fnIdx = 0;
    let doneValue: LLMDone | undefined;
    while (fnIdx < functions.length && !doneValue) {
      const fnName = functions[fnIdx]!;
      let attempt: Response;
      try {
        attempt = await fetch(`${base}/api/agent/v3/llm_utils_chat`, {
          method: "POST",
          headers: makeHeaders(),
          body: JSON.stringify({ ...body, function: fnName }),
          signal,
        });
      } catch (err) {
        if (signal.aborted) throw err;
        lastTransport = err;
        console.error(
          `[trae] llm_utils_chat function=${fnName} transport error: ${describeTransport(err).slice(0, 200)}`,
        );
        // Transient network failures (reset/TLS blip, DNS, socket) get
        // the shared backoff schedule (retry.ts: 1s/2s/4s/8s) on the
        // SAME function before falling through the roster — a real
        // disconnect usually outlasts a fixed 800ms+2s. Non-transient
        // fetch failures (bad URL config etc.) skip straight to the
        // next function / final error instead of burning the budget.
        if (
          isRetryableTransportError(err) &&
          transportRetries < this.retryDelaysMs.length
        ) {
          transportRetries++;
          const waitMs = retryDelayMs(transportRetries, this.retryDelaysMs);
          this.onRetry?.(transportRetries, this.retryDelaysMs.length, waitMs);
          if (await sleepRetryDelay(waitMs, signal)) throw err;
          continue;
        }
        transportRetries = 0;
        httpRetries = 0;
        fnIdx++;
        continue;
      }
      if (!attempt.ok || !attempt.body) {
        lastStatus = attempt.status;
        const retryAfterMs = parseRetryAfterMs(attempt.headers.get("retry-after"));
        lastText = attempt.body ? (await attempt.text()).slice(0, 400) : "";
        if (
          lastStatus === 401 &&
          !this.refreshAttempted &&
          this.source.refreshToken &&
          (await this.refreshTraeToken())
        ) {
          this.refreshAttempted = true;
          continue; // retry the same function with the fresh token
        }
        if (lastStatus === 401) this.refreshAttempted = true;
        console.error(
          `[trae] llm_utils_chat function=${fnName} HTTP ${lastStatus}: ${lastText.slice(0, 120)}`,
        );
        if (
          (lastStatus === 400 || lastStatus === 422) &&
          dropReasoning()
        ) {
          console.error(
            `[trae] retrying function=${fnName} without reasoning_effort (model rejected the level)`,
          );
          continue;
        }
        if (
          (lastStatus === 400 || lastStatus === 422) &&
          dropImages()
        ) {
          console.error(
            `[trae] retrying function=${fnName} with images replaced by text placeholders (model rejected image input)`,
          );
          continue;
        }
        // Transient HTTP failures (408/429/5xx — gateway restart,
        // overload, brief outage) retry the SAME function on the shared
        // backoff; a server Retry-After can lengthen one wait but is
        // capped at the last backoff step so the turn stays bounded.
        // 402/401/403/404 deliberately fall through: balance/auth
        // rejections will not heal by resending, and the roster
        // fall-through preserves the existing fail-fast error.
        if (
          isRetryableHttpStatus(lastStatus) &&
          !isBillingError({ status: lastStatus, message: lastText }) &&
          httpRetries < this.retryDelaysMs.length
        ) {
          httpRetries++;
          const backoff = retryDelayMs(httpRetries, this.retryDelaysMs);
          const cap = this.retryDelaysMs[this.retryDelaysMs.length - 1] ?? backoff;
          const waitMs = Math.min(Math.max(backoff, retryAfterMs ?? 0), cap);
          console.error(
            `[trae] llm_utils_chat function=${fnName} HTTP ${lastStatus} — retry ${httpRetries}/${this.retryDelaysMs.length} in ${waitMs}ms`,
          );
          this.onRetry?.(httpRetries, this.retryDelaysMs.length, waitMs, lastStatus);
          if (await sleepRetryDelay(waitMs, signal)) {
            throw new Error(`Trae llm_utils_chat HTTP ${lastStatus}: ${lastText}`);
          }
          continue;
        }
        httpRetries = 0;
        transportRetries = 0;
        fnIdx++;
        continue;
      }
      try {
        doneValue = yield* attemptStream(attempt);
      } catch (err) {
        if (err instanceof PreStreamError) {
          if (dropReasoning()) {
            console.error(
              `[trae] pre-stream error (${err.message}) — retrying function=${fnName} without reasoning_effort`,
            );
            continue;
          }
          if (dropImages()) {
            console.error(
              `[trae] pre-stream error (${err.message}) — retrying function=${fnName} with images replaced by text placeholders`,
            );
            continue;
          }
          if (fnIdx < functions.length - 1) {
            console.error(
              `[trae] llm_utils_chat function=${fnName} pre-stream error: ${err.message} — trying next function`,
            );
            fnIdx++;
            continue;
          }
        }
        throw err;
      }
    }
    if (!doneValue) {
      if (lastStatus > 0) {
        throw new Error(`Trae llm_utils_chat HTTP ${lastStatus}: ${lastText}`);
      }
      throw new Error(
        `Trae llm_utils_chat transport error: ${describeTransport(lastTransport)}（模型 ${this.cfg.model} @ ${base}）`,
      );
    }
    return doneValue;
  }
}
