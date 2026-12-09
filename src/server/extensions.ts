/**
 * Desktop-facing discovery for two extension surfaces:
 *
 * - MCP servers configured in `.harness/mcp.json` (the same file the CLI
 *   McpClient reads). Listing is config-only and fast; an explicit probe
 *   additionally spawns each server via McpClient to report live status,
 *   then disconnects. Env values are never returned — only key names.
 * - Plugins: directories containing a `plugin.json` manifest under
 *   `<workspace>/.harness/plugins/` or `~/.witness/plugins/`. A manifest may
 *   declare an OpenAI-compatible `provider` (endpoint/models/Key env); the
 *   desktop offers those models once configured, and per-prompt selection
 *   applies the endpoint via the custom-profile path.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "../core/types.js";
import { McpClient } from "../core/mcp.js";
import { fetchModels } from "../core/models.js";
import { traeIdentityHeaders } from "../llm/trae.js";

export type McpSource = "workspace" | "user" | "workbuddy" | "codebuddy";

export interface McpServerSummary {
  name: string;
  command: string;
  /** Remote HTTP MCP endpoint (streamableHttp entries have no command). */
  url?: string;
  args: string[];
  /** Names of env vars the server expects (values never leave the server). */
  envKeys: string[];
  /** null = not probed this request. */
  connected: boolean | null;
  toolCount: number;
  error?: string;
  /** Which config file declared this server. */
  source: McpSource;
}

export interface McpListResult {
  servers: McpServerSummary[];
  configError?: string;
}

type McpConfigEntry = {
  name?: unknown;
  command?: unknown;
  url?: unknown;
  disabled?: unknown;
  args?: unknown;
  env?: unknown;
};

function mcpSourceFiles(cfg: Config): Array<{ source: McpSource; file: string }> {
  return [
    { source: "workspace", file: join(cfg.workspaceRoot, ".harness", "mcp.json") },
    { source: "user", file: join(homedir(), ".witness", "mcp.json") },
    { source: "workbuddy", file: join(homedir(), ".workbuddy", "mcp.json") },
    { source: "codebuddy", file: join(homedir(), ".codebuddy", "mcp.json") },
  ];
}

/** Tolerant parse: {servers:[...]} | {mcpServers:{name:{...}}} | {name:{...}}. */
function parseMcpEntries(parsed: unknown): McpConfigEntry[] {
  if (typeof parsed !== "object" || parsed === null) return [];
  const root = parsed as Record<string, unknown>;
  if (Array.isArray(root["servers"])) {
    return (root["servers"] as unknown[]).filter(
      (s): s is McpConfigEntry => typeof s === "object" && s !== null,
    );
  }
  const map = (root["mcpServers"] ?? root) as Record<string, unknown>;
  return Object.entries(map)
    .filter(([, v]) => typeof v === "object" && v !== null)
    .map(([name, v]) => ({ name, ...(v as Record<string, unknown>) }));
}

function readMcpFile(file: string): { entries: McpConfigEntry[]; error?: string } {
  if (!existsSync(file)) return { entries: [] };
  try {
    return { entries: parseMcpEntries(JSON.parse(readFileSync(file, "utf8"))) };
  } catch (e) {
    return { entries: [], error: `${file} 解析失败：${(e as Error).message}` };
  }
}

function summarizeEntry(entry: McpConfigEntry, source: McpSource): McpServerSummary {
  const env =
    typeof entry.env === "object" && entry.env !== null
      ? Object.keys(entry.env as Record<string, unknown>)
      : [];
  const url = typeof entry.url === "string" && entry.url ? entry.url : undefined;
  return {
    name: typeof entry.name === "string" && entry.name ? entry.name : "(未命名)",
    command: typeof entry.command === "string" ? entry.command : "",
    ...(url ? { url } : {}),
    args: Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === "string")
      : [],
    envKeys: env,
    connected: null,
    toolCount: 0,
    source,
  };
}

/**
 * List installed MCP servers across all known config sources (workspace
 * wins on name conflicts). With `probe`, workspace servers are spawned
 * once via McpClient to report connected/toolCount, then disconnected;
 * `onlyName` restricts the probe merge to one server.
 */
export async function listMcpServers(
  cfg: Config,
  probe: boolean,
  onlyName?: string,
): Promise<McpListResult> {
  const byName = new Map<string, McpServerSummary>();
  let workspaceError: string | undefined;
  for (const { source, file } of mcpSourceFiles(cfg)) {
    const { entries, error } = readMcpFile(file);
    if (error && source === "workspace") workspaceError = error;
    for (const entry of entries) {
      if (entry.disabled === true) continue;
      const summary = summarizeEntry(entry, source);
      if (!byName.has(summary.name)) byName.set(summary.name, summary);
    }
  }
  const servers = [...byName.values()];
  const result: McpListResult = {
    servers,
    ...(workspaceError ? { configError: workspaceError } : {}),
  };
  const workspaceServers = servers.filter((s) => s.source === "workspace");
  if (!probe || workspaceServers.length === 0) return result;

  const client = new McpClient(cfg);
  try {
    const statuses = await client.connectAll();
    const byStatus = new Map(statuses.map((s) => [s.name, s]));
    for (const server of workspaceServers) {
      if (onlyName && server.name !== onlyName) continue;
      const status = byStatus.get(server.name);
      if (!status) continue;
      server.connected = status.connected;
      server.toolCount = status.toolCount;
      if (status.error) server.error = status.error;
    }
    return result;
  } finally {
    client.disconnect();
  }
}

function workspaceMcpFile(cfg: Config): string {
  return join(cfg.workspaceRoot, ".harness", "mcp.json");
}

/** Add/replace a server in the workspace .harness/mcp.json (servers form). */
export function addMcpServer(
  cfg: Config,
  entry: { name: string; command: string; args?: string[]; env?: Record<string, string> },
): boolean {
  const name = entry.name.trim();
  if (!name || !entry.command.trim()) return false;
  const file = workspaceMcpFile(cfg);
  let doc: Record<string, unknown> = {};
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (typeof parsed === "object" && parsed !== null) doc = parsed as Record<string, unknown>;
    }
  } catch {
    return false;
  }
  const servers = Array.isArray(doc["servers"]) ? [...(doc["servers"] as McpConfigEntry[])] : [];
  const clean: McpConfigEntry = {
    name,
    command: entry.command.trim(),
    ...(entry.args?.length ? { args: entry.args } : {}),
    ...(entry.env && Object.keys(entry.env).length ? { env: entry.env } : {}),
  };
  const idx = servers.findIndex((s) => s && typeof s === "object" && s.name === name);
  if (idx >= 0) servers[idx] = clean;
  else servers.push(clean);
  doc["servers"] = servers;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

/** Remove a server from the workspace config (other sources untouched). */
export function removeMcpServer(cfg: Config, name: string): boolean {
  const file = workspaceMcpFile(cfg);
  if (!existsSync(file)) return false;
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    let changed = false;
    if (Array.isArray(doc["servers"])) {
      const before = doc["servers"].length;
      doc["servers"] = (doc["servers"] as McpConfigEntry[]).filter((s) => s?.name !== name);
      changed = (doc["servers"] as unknown[]).length !== before;
    }
    const map = doc["mcpServers"] as Record<string, unknown> | undefined;
    if (map && typeof map === "object" && name in map) {
      delete map[name];
      changed = true;
    }
    if (!changed) return false;
    writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}


export interface PluginProviderModel {
  id: string;
  label: string;
  hint: string;
}

/**
 * A plugin may declare an OpenAI-compatible model provider. Witness treats
 * it like a builtin preset: the desktop offers its models once configured,
 * and per-prompt selection sends endpoint/key to the server, which applies
 * them per session (see LiveSession.applyModelSelection custom branch).
 */
export interface PluginProviderAuth {
  /**
   * Home-relative token file ("~/.trae-cn/trae-jwt-token"); a "*" segment
   * matches the first file in that directory (DSH vault layout).
   */
  file: string;
  format: "raw" | "json";
  /** Dotted JSON path for format=json (default "accessToken"). */
  field?: string;
}

export interface PluginProvider {
  id: string;
  label: string;
  baseURL: string;
  defaultModel: string;
  keyEnv: string;
  keyHint: string;
  keyUrl: string;
  models: PluginProviderModel[];
  /** Local login-file credential source (desktop app session reuse). */
  auth?: PluginProviderAuth;
  /** True when the auth file currently exists on this machine. */
  authAvailable?: boolean;
}

function parsePluginAuth(raw: unknown): PluginProviderAuth | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const a = raw as Record<string, unknown>;
  const file = typeof a.file === "string" ? a.file.trim() : "";
  if (!file.startsWith("~/") && !file.startsWith("~\\")) return undefined;
  const format = a.format === "json" ? "json" : "raw";
  const field =
    typeof a.field === "string" && /^[A-Za-z0-9_.]+$/.test(a.field) ? a.field : undefined;
  return { file, format, ...(field ? { field } : {}) };
}

/** Resolve an auth.file spec to an existing absolute path, if any. */
export function resolveAuthFile(file: string): string | undefined {
  const rel = file.replace(/^~\//, "").replace(/^~\\/, "");
  const star = rel.indexOf("*");
  if (star < 0) {
    const abs = join(homedir(), rel);
    return existsSync(abs) ? abs : undefined;
  }
  const dirPart = rel.slice(0, star).replace(/[/\\][^/\\]*$/, "");
  const dir = join(homedir(), dirPart);
  if (!existsSync(dir)) return undefined;
  try {
    const hit = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()[0];
    return hit ? join(dir, hit) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read a plugin provider's local login token (server-side only; never
 * logged or returned to clients). Returns undefined when unavailable.
 */
export function readPluginToken(auth: PluginProviderAuth): string | undefined {
  try {
    const path = resolveAuthFile(auth.file);
    if (!path) return undefined;
    const raw = readFileSync(path, "utf8").trim();
    if (!raw) return undefined;
    if (auth.format === "raw") return raw.slice(0, 8192);
    let cur: unknown = JSON.parse(raw);
    for (const key of (auth.field ?? "accessToken").split(".")) {
      if (Array.isArray(cur) && /^\d+$/.test(key)) {
        cur = cur[Number(key)];
        continue;
      }
      if (typeof cur !== "object" || cur === null) return undefined;
      cur = (cur as Record<string, unknown>)[key];
    }
    return typeof cur === "string" && cur ? cur.slice(0, 8192) : undefined;
  } catch {
    return undefined;
  }
}

export interface PluginSummary {
  name: string;
  version: string;
  description: string;
  /** Manifest directory. */
  path: string;
  source: "workspace" | "user" | "bundled";
  provider?: PluginProvider;
}

function parsePluginProvider(raw: unknown): PluginProvider | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const p = raw as Record<string, unknown>;
  const id = typeof p.id === "string" ? p.id.trim().toLowerCase() : "";
  const baseURL = typeof p.baseURL === "string" ? p.baseURL.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return undefined;
  if (!/^https?:\/\//i.test(baseURL)) return undefined;
  const label = typeof p.label === "string" && p.label.trim() ? p.label.trim() : id;
  const str = (v: unknown, fallback: string) =>
    typeof v === "string" && v.trim() ? v.trim() : fallback;
  const models: PluginProviderModel[] = [];
  if (Array.isArray(p.models)) {
    for (const entry of p.models.slice(0, 20)) {
      if (typeof entry === "string" && entry.trim()) {
        models.push({ id: entry.trim(), label: entry.trim(), hint: "" });
      } else if (typeof entry === "object" && entry !== null) {
        const m = entry as Record<string, unknown>;
        const mid = typeof m.id === "string" ? m.id.trim() : "";
        if (!mid) continue;
        models.push({
          id: mid,
          label: str(m.label, mid),
          hint: str(m.hint, ""),
        });
      }
    }
  }
  const defaultModel = str(p.defaultModel, models[0]?.id ?? "");
  if (!defaultModel) return undefined;
  if (!models.some((m) => m.id === defaultModel)) {
    models.unshift({ id: defaultModel, label: defaultModel, hint: "" });
  }
  const auth = parsePluginAuth(p.auth);
  return {
    id,
    label,
    baseURL: baseURL.replace(/\/+$/, ""),
    defaultModel,
    keyEnv: str(p.keyEnv, `${id.toUpperCase().replace(/-/g, "_")}_API_KEY`),
    keyHint: str(p.keyHint, "sk-..."),
    keyUrl: str(p.keyUrl, ""),
    models,
    ...(auth ? { auth, authAvailable: resolveAuthFile(auth.file) !== undefined } : {}),
  };
}

function scanPluginDir(root: string, source: PluginSummary["source"]): PluginSummary[] {
  if (!existsSync(root)) return [];
  const found: PluginSummary[] = [];
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  for (const dir of dirs) {
    const pluginDir = join(root, dir);
    const manifestFile = join(pluginDir, "plugin.json");
    if (!existsSync(manifestFile)) continue;
    try {
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<
        string,
        unknown
      >;
      const provider = parsePluginProvider(manifest.provider);
      found.push({
        name:
          typeof manifest.name === "string" && manifest.name ? manifest.name : dir,
        version: typeof manifest.version === "string" ? manifest.version : "",
        description:
          typeof manifest.description === "string" ? manifest.description : "",
        path: pluginDir,
        source,
        ...(provider ? { provider } : {}),
      });
    } catch {
      // A broken manifest is surfaced by name so the user can fix it.
      found.push({
        name: dir,
        version: "",
        description: "plugin.json 解析失败",
        path: pluginDir,
        source,
      });
    }
  }
  return found;
}

const discoveryCache = new Map<string, { at: number; models: PluginProviderModel[] }>();

async function fetchJson(url: string, token: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Decode a JWT payload (no signature check — only for identity claims). */
function jwtClaims(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1] ?? "";
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const nested = parsed["data"];
    return typeof nested === "object" && nested !== null
      ? { ...parsed, ...(nested as Record<string, unknown>) }
      : parsed;
  } catch {
    return {};
  }
}

function traceHeaders(): Record<string, string> {
  const traceId = Array.from({ length: 32 }, () =>
    Math.floor(Math.random() * 16).toString(16),
  ).join("");
  return {
    "x-custom-trace-id": traceId,
    "x-flow-traceparent": `04-${traceId}-${traceId.slice(0, 16)}-01`,
    "request-traffic-type": "prod",
  };
}

/** Trae CN identity headers (mirrors the desktop client's own requests). */
function traeHeaders(token: string): Record<string, string> {
  const claims = jwtClaims(token);
  const uid = String(claims["id"] ?? claims["sub"] ?? claims["user_id"] ?? "");
  const requestId = randomUUID();
  return {
    Authorization: `Cloud-IDE-JWT ${token}`,
    "X-Ide-Token": token,
    "X-Cloudide-Token": token,
    "x-plugin-channel": "icube-ai",
    "x-app-id": "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
    "User-Agent": "Trae/1.0.0",
    ...traceHeaders(),
    ...traeIdentityHeaders(),
    ...(uid ? { "x-uid": uid } : {}),
    "x-request-id": requestId,
    "x-trae-request-id": requestId,
  };
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/** Trae CN catalog: POST /api/ide/v1/get_detail_param per directory function. */
async function discoverTraeModels(baseURL: string, token: string): Promise<PluginProviderModel[]> {
  const byId = new Map<string, PluginProviderModel>();
  const functions = ["solo_work_remote", "solo_work_lite", "solo_agent_remote", "chat_v3", "solo_coder"];
  // Functions are independent rosters: ask in parallel (sequential asks turn
  // one slow gateway into a multi-second stall), merge in priority order.
  const perFunction = await Promise.all(
    functions.map(async (fn) => {
      try {
        const doc = asRecord(
          await fetchJson(`${baseURL}/api/ide/v1/get_detail_param`, token, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...traeHeaders(token) },
            body: JSON.stringify({
              function: fn,
              config_names: null,
              need_prompt: false,
              current_config_info: null,
              poly_prompt: true,
              mode_type: null,
              agent_type: null,
            }),
          }),
        );
        return Array.isArray(doc?.["config_info_list"]) ? doc["config_info_list"] : [];
      } catch (err) {
        return { error: `${fn}: ${String(err).slice(0, 120)}` };
      }
    }),
  );
  let firstError = "";
  for (const list of perFunction) {
    if (!Array.isArray(list)) {
      if (!firstError && typeof (list as { error?: string }).error === "string") {
        firstError = (list as { error: string }).error;
      }
      continue;
    }
    for (const raw of list) {
      const config = asRecord(raw);
      const id = typeof config?.["config_name"] === "string" ? config["config_name"] : "";
      if (!id || byId.has(id)) continue;
      const display = asRecord(config?.["display_config"]);
      const name =
        typeof display?.["display_name"] === "string" && display["display_name"] !== "-"
          ? display["display_name"]
          : id;
      let hint = "";
      const contactRaw = config?.["display_contact_config"];
      if (typeof contactRaw === "string" && contactRaw) {
        try {
          const parsed = asRecord(JSON.parse(contactRaw));
          const rate = asRecord(asRecord(parsed?.["consumption_rate"])?.["data"])?.["rate"];
          if (typeof rate === "number" && rate > 0) hint = `${rate}x`;
        } catch {
          /* hint is decorative */
        }
      }
      byId.set(id, { id, label: name, hint });
    }
  }
  if (!byId.size && firstError) {
    console.error(`[plugins] trae discovery failed (${firstError})`);
  }
  return [...byId.values()];
}

/** WorkBuddy catalog: GET /v3/config (app channel doc), cli roster order. */
async function discoverWorkbuddyModels(baseURL: string, token: string): Promise<PluginProviderModel[]> {
  const origin = new URL(baseURL).origin;
  const claims = jwtClaims(token);
  const uid = String(claims["sub"] ?? claims["uid"] ?? "");
  const identityHeaders: Record<string, string> = {
    Origin: "https://www.workbuddy.cn",
    Referer: "https://www.workbuddy.cn/",
    "User-Agent": "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0",
    ...(uid ? { "X-User-Id": uid } : {}),
  };
  const readDoc = async (path: string): Promise<Record<string, unknown> | undefined> => {
    const envelope = asRecord(await fetchJson(`${origin}${path}`, token, { headers: identityHeaders }));
    if (!envelope) return undefined;
    // Gateway envelope: { code: 0, data: {...} }.
    if (envelope["code"] !== undefined && envelope["code"] !== 0) return undefined;
    return asRecord(envelope["data"]) ?? envelope;
  };
  let doc = await readDoc("/v3/config").catch(() => undefined);
  if (!doc || !Array.isArray(doc["models"])) {
    doc = await readDoc("/v2/enterprises/personal/models").catch(() => undefined);
  }
  if (!doc) return [];
  const rawModels = Array.isArray(doc?.["models"]) ? doc["models"] : [];
  const byId = new Map<string, PluginProviderModel>();
  for (const raw of rawModels) {
    const m = asRecord(raw);
    const id = typeof m?.["id"] === "string" ? m["id"] : "";
    if (!id || m?.["disabled"] === true) continue;
    const name = typeof m?.["name"] === "string" && m["name"] ? m["name"] : id;
    let hint = "";
    const credits = m?.["credits"];
    const rate =
      typeof credits === "number"
        ? credits
        : typeof asRecord(credits)?.["multiplier"] === "number"
          ? (asRecord(credits) as Record<string, unknown>)["multiplier"] as number
          : typeof asRecord(credits)?.["rate"] === "number"
            ? (asRecord(credits) as Record<string, unknown>)["rate"] as number
            : undefined;
    if (typeof rate === "number" && rate > 0) hint = `${rate}x`;
    byId.set(id, { id, label: name, hint });
  }
  // Prefer the cli agent roster order when the document carries one.
  const agents = Array.isArray(doc?.["agents"]) ? doc["agents"] : [];
  for (const a of agents) {
    const agent = asRecord(a);
    if (agent?.["name"] === "cli" && Array.isArray(agent["models"])) {
      const ordered = (agent["models"] as unknown[]).flatMap((id) => {
        const model = typeof id === "string" ? byId.get(id) : undefined;
        return model && !/^(auto|router)/i.test(model.id) ? [model] : [];
      });
      if (ordered.length) return ordered;
    }
  }
  return [...byId.values()].filter((m) => !/^(auto|router)/i.test(m.id));
}

/**
 * Like listPlugins, but plugin providers backed by a local login file get
 * their model catalog discovered live (platform catalogs are account-
 * specific and change often — hardcoded lists go stale immediately).
 * Results are cached for 5 minutes. Failure keeps declared fallbacks.
 */
export async function listPluginsWithDiscovery(cfg: Config): Promise<PluginSummary[]> {
  const list = listPlugins(cfg);
  await Promise.all(
    list.map(async (p) => {
      const provider = p.provider;
      if (!provider?.auth) return;
      const token = readPluginToken(provider.auth);
      if (!token) return;
      const cacheKey = `${provider.id}@${provider.baseURL}`;
      const cached = discoveryCache.get(cacheKey);
      let models: PluginProviderModel[] | undefined;
      // Cache hits live 5 min; empty (failed) results cache for 60s so a
      // rejecting gateway isn't hammered by every panel mount.
      if (
        cached &&
        (cached.models.length > 0 || Date.now() - cached.at < 60 * 1000) &&
        Date.now() - cached.at < 5 * 60 * 1000
      ) {
        models = cached.models;
      } else {
        try {
          if (provider.id === "trae") {
            models = await discoverTraeModels(provider.baseURL, token);
          } else if (provider.id === "workbuddy") {
            models = await discoverWorkbuddyModels(provider.baseURL, token);
          } else {
            const ids = await fetchModels(provider.baseURL, token, 4000).catch(
              () => [] as string[],
            );
            models = ids.map((id) => ({ id, label: id, hint: "" }));
          }
        } catch (err) {
          models = undefined;
          console.error(
            `[plugins] model discovery failed for ${provider.id}: ${String(err).slice(0, 160)}`,
          );
        }
        discoveryCache.set(cacheKey, { at: Date.now(), models: models ?? [] });
      }
      if (!models?.length) return;
      p.provider = {
        ...provider,
        models,
        defaultModel: models.some((m) => m.id === provider.defaultModel)
          ? provider.defaultModel
          : models[0]!.id,
      };
    }),
  );
  return list;
}

/**
 * Discover installed plugins. Workspace plugins shadow user plugins, which
 * shadow the bundled ones shipped with the server (lowest priority).
 * Sorted by name.
 */
export function listPlugins(cfg: Config): PluginSummary[] {
  const workspace = scanPluginDir(
    join(cfg.workspaceRoot, ".harness", "plugins"),
    "workspace",
  );
  const user = scanPluginDir(join(homedir(), ".witness", "plugins"), "user");
  // Bundled: staged next to the server build (resources/server/plugins in
  // the packaged app; absent in a plain checkout). Server root derivation
  // mirrors config.ts: two levels up from this module's file.
  const serverRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const bundled = scanPluginDir(join(serverRoot, "plugins"), "bundled");
  const byName = new Map<string, PluginSummary>();
  for (const p of bundled) byName.set(p.name, p);
  for (const p of user) byName.set(p.name, p);
  for (const p of workspace) byName.set(p.name, p);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
