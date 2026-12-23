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
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "../core/types.js";
import { McpClient } from "../core/mcp.js";
import { fetchModels } from "../core/models.js";
import { traeIdentityHeaders } from "../llm/trae.js";

export type McpSource = "workspace" | "user" | "workbuddy" | "codebuddy" | "bundled";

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

/**
 * Bundled plugins that ship an MCP server: directories under the
 * bundled plugins root whose plugin.json declares
 * `mcp: { serverName, script }`. The desktop panel lists them as
 * installable (one click writes the workspace config); they are NOT
 * auto-connected — only workspace config drives tool execution, same
 * as the other non-workspace sources. Dir override via
 * WITNESS_BUNDLED_PLUGINS_DIR (tests / alternate layouts).
 */
function bundledPluginMcpEntries(): Array<{ entry: McpConfigEntry; source: McpSource }> {
  const override = process.env.WITNESS_BUNDLED_PLUGINS_DIR;
  // Bundled roots first (dev/packaged layouts), then the user's local
  // plugin dir — plugins are no longer shipped in the installer, so
  // ~/.witness/plugins is where MCP-capable plugins live now. The
  // env override (tests) pins discovery to a single root.
  const roots: Array<{ dir: string; source: McpSource }> = override
    ? [{ dir: override, source: "bundled" }]
    : [
        {
          dir: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugins"),
          source: "bundled",
        },
        { dir: join(homedir(), ".witness", "plugins"), source: "user" },
      ];
  const disabled = disabledPluginNames();
  const out: Array<{ entry: McpConfigEntry; source: McpSource }> = [];
  const seen = new Set<string>();
  for (const { dir: root, source } of roots) {
    if (!existsSync(root)) continue;
    const entries: McpConfigEntry[] = [];
    for (const sub of readdirSync(root, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const dir = join(root, sub.name);
      const manifestPath = join(dir, "plugin.json");
      if (!existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          name?: unknown;
          mcp?: { serverName?: unknown; script?: unknown };
        };
        const script = typeof manifest.mcp?.script === "string" ? manifest.mcp.script : "";
        if (!script) continue;
        const scriptPath = join(dir, script);
        if (!existsSync(scriptPath)) continue;
        const serverName =
          typeof manifest.mcp?.serverName === "string" && manifest.mcp.serverName
            ? manifest.mcp.serverName
            : typeof manifest.name === "string" && manifest.name
              ? manifest.name
              : sub.name;
        if (disabled.has(serverName.trim().toLowerCase())) continue;
        entries.push({ name: serverName, command: "node", args: [scriptPath] });
      } catch {
        /* malformed manifest: skip like other discovery paths */
      }
    }
    for (const entry of entries) {
      const key = String(entry.name ?? "").trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ entry, source });
    }
  }
  return out;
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
  // Bundled plugin MCP servers last: a workspace entry of the same
  // name (installed from here) wins and hides the bundled row.
  for (const { entry, source } of bundledPluginMcpEntries()) {
    const summary = summarizeEntry(entry, source);
    if (!byName.has(summary.name)) byName.set(summary.name, summary);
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
  /** Image-input capability when the catalog declares it. */
  supportsImages?: boolean;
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
  /** Dotted JSON path of the refresh token (format=json), for renewal. */
  refreshField?: string;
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
  const refreshField =
    typeof a.refreshField === "string" && /^[A-Za-z0-9_.]+$/.test(a.refreshField)
      ? a.refreshField
      : undefined;
  return {
    file,
    format,
    ...(field ? { field } : {}),
    ...(refreshField ? { refreshField } : {}),
  };
}

/** Resolve an auth.file spec to an existing absolute path, if any.
 *  Audit L3: the spec comes from a plugin manifest, so reject absolute
 *  paths/`..` escapes and keep both the literal file AND the `*` glob
 *  directory strictly inside the user's home directory. */
export function resolveAuthFile(file: string): string | undefined {
  const rawRel = file.replace(/^~[/\\]/, "");
  if (!rawRel || isAbsolute(rawRel) || /^[a-zA-Z]:/.test(rawRel)) return undefined;
  const home = resolve(homedir());
  const insideHome = (p: string): boolean => {
    const r = resolve(p);
    if (process.platform === "win32") {
      const rl = r.toLowerCase();
      const hl = home.toLowerCase();
      return rl === hl || rl.startsWith(hl + "\\") || rl.startsWith(hl + "/");
    }
    return r === home || r.startsWith(home + "/");
  };
  const rel = rawRel;
  const star = rel.indexOf("*");
  if (star < 0) {
    const abs = resolve(home, rel);
    return insideHome(abs) && existsSync(abs) ? abs : undefined;
  }
  // Only a single trailing `*` in the basename is supported as a glob
  // (`dir/*.json`); anything else (`*` in a directory segment, `**`) is
  // rejected rather than guessed at.
  const prefix = rel.slice(0, star);
  if (rel.indexOf("*", star + 1) >= 0) return undefined;
  const suffix = rel.slice(star + 1);
  // A `*` cannot span directories: the suffix must be part of the filename.
  if (suffix.includes("/") || suffix.includes("\\")) return undefined;
  const slash = Math.max(prefix.lastIndexOf("/"), prefix.lastIndexOf("\\"));
  const dirPart = slash >= 0 ? prefix.slice(0, slash) : ".";
  const namePrefix = slash >= 0 ? prefix.slice(slash + 1) : prefix;
  const dir = resolve(home, dirPart || ".");
  if (!insideHome(dir) || !existsSync(dir)) return undefined;
  const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(
    `^${escapeRe(namePrefix)}.*${escapeRe(suffix)}$`,
    process.platform === "win32" ? "i" : "",
  );
  try {
    const hit = readdirSync(dir)
      .filter((f) => matcher.test(f) && existsSync(join(dir, f)))
      .sort()[0];
    if (!hit) return undefined;
    const abs = join(dir, hit);
    return insideHome(abs) ? abs : undefined;
  } catch {
    return undefined;
  }
}

function getDotted(root: unknown, dottedPath: string): unknown {
  let cur: unknown = root;
  for (const key of dottedPath.split(".")) {
    if (Array.isArray(cur) && /^\d+$/.test(key)) {
      cur = cur[Number(key)];
      continue;
    }
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/**
 * A plugin provider's local login credential (server-side only; never
 * logged or returned to clients). `filePath`/`auth` let token-renewing
 * adapters write refreshed tokens back to the same login file.
 */
export interface PluginCredential {
  accessToken: string;
  refreshToken?: string;
  filePath?: string;
  auth?: PluginProviderAuth;
  /** Index into a `credentials[]` array document, when selection picked one. */
  credentialIndex?: number;
  host?: string;
  userId?: string;
  edition?: string;
  expiresAtMs?: number;
}

function credentialExpiryMs(rec: Record<string, unknown>): number {
  const v = rec["expiresAtMs"] ?? rec["expiredAt"] ?? rec["expiresAt"];
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    return v > 1e11 ? v : v * 1000;
  }
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

export function readPluginCredential(auth: PluginProviderAuth): PluginCredential | undefined {
  try {
    const path = resolveAuthFile(auth.file);
    if (!path) return undefined;
    const raw = readFileSync(path, "utf8").trim();
    if (!raw) return undefined;
    if (auth.format === "raw") {
      return { accessToken: raw.slice(0, 8192), filePath: path, auth };
    }
    const doc: unknown = JSON.parse(raw);
    const fieldPath = auth.field ?? "accessToken";
    const parts = fieldPath.split(".");
    const docRecord = doc as Record<string, unknown>;
    // Multi-account documents ({credentials:[…]}): the declared index is
    // often stale (the first entry is frequently an expired sign-in,
    // observed live on Trae: credentials[0] expired while [2] was still
    // valid). Pick the record with the latest expiry instead — the same
    // incumbent rule DSH's credential store uses — preferring one that
    // carries a refresh token on ties.
    if (
      parts[0] === "credentials" &&
      /^\d+$/.test(parts[1] ?? "") &&
      Array.isArray(docRecord["credentials"])
    ) {
      const arr = docRecord["credentials"] as unknown[];
      let bestIdx = -1;
      let bestExp = -1;
      let bestHasRefresh = false;
      arr.forEach((entry, i) => {
        if (typeof entry !== "object" || entry === null) return;
        const rec = entry as Record<string, unknown>;
        const hasTok =
          typeof rec["accessToken"] === "string" && rec["accessToken"] !== "";
        if (!hasTok) return;
        const exp = credentialExpiryMs(rec);
        const hasRefresh = typeof rec["refreshToken"] === "string" && rec["refreshToken"] !== "";
        if (exp > bestExp || (exp === bestExp && hasRefresh && !bestHasRefresh)) {
          bestIdx = i;
          bestExp = exp;
          bestHasRefresh = hasRefresh;
        }
      });
      if (bestIdx >= 0) {
        const rec = arr[bestIdx] as Record<string, unknown>;
        const rest = parts.slice(2).join(".");
        const access = rest ? getDotted(rec, rest) : rec["accessToken"];
        if (typeof access === "string" && access) {
          const refreshRest = auth.refreshField
            ? auth.refreshField.replace(/^credentials\.\d+\./, "")
            : undefined;
          const refresh = refreshRest ? getDotted(rec, refreshRest) : undefined;
          const str = (k: string) =>
            typeof rec[k] === "string" && rec[k] ? (rec[k] as string) : undefined;
          return {
            accessToken: access.slice(0, 8192),
            ...(typeof refresh === "string" && refresh
              ? { refreshToken: refresh.slice(0, 8192) }
              : {}),
            filePath: path,
            auth,
            credentialIndex: bestIdx,
            host: str("host"),
            userId: str("userId"),
            edition: str("edition"),
            ...(bestExp > 0 ? { expiresAtMs: bestExp } : {}),
          };
        }
      }
    }
    const access = getDotted(doc, fieldPath);
    if (typeof access !== "string" || !access) return undefined;
    const refresh = auth.refreshField ? getDotted(doc, auth.refreshField) : undefined;
    return {
      accessToken: access.slice(0, 8192),
      ...(typeof refresh === "string" && refresh ? { refreshToken: refresh.slice(0, 8192) } : {}),
      filePath: path,
      auth,
    };
  } catch {
    return undefined;
  }
}

/**
 * Read a plugin provider's local login token (server-side only; never
 * logged or returned to clients). Returns undefined when unavailable.
 */
export function readPluginToken(auth: PluginProviderAuth): string | undefined {
  return readPluginCredential(auth)?.accessToken;
}

export interface PluginSummary {
  name: string;
  version: string;
  description: string;
  /** Manifest directory. */
  path: string;
  source: "workspace" | "user" | "bundled";
  provider?: PluginProvider;
  /** Skill payload declared by the manifest (`skill: { dir }`,
   *  relative to the plugin directory). When enabled, its directory
   *  is advertised to the model via the skill catalog section. */
  skill?: { dir: string };
  /** False when the user disabled this plugin in the panel: it stays
   *  listed (so it can be re-enabled) but its provider models and
   *  bundled MCP entry are not surfaced. */
  enabled: boolean;
}

/** Persisted enable/disable state (~/.witness/plugins-state.json). */
function pluginsStateFile(): string {
  return (
    process.env.WITNESS_PLUGINS_STATE_FILE ??
    join(homedir(), ".witness", "plugins-state.json")
  );
}

export function disabledPluginNames(): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(pluginsStateFile(), "utf8")) as {
      disabled?: unknown;
    };
    if (!Array.isArray(raw.disabled)) return new Set();
    return new Set(
      raw.disabled
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

export interface BundledSkill {
  name: string;
  description: string;
  /** Absolute skill directory (contains SKILL.md). */
  dir: string;
}

/**
 * Directories the file sandbox may READ outside the workspace in
 * "trusted" tier: every discovered skill dir, the bundled plugin
 * roots, and the user-level plugin/skill stores. These are exactly
 * the places the system prompt points the model at (SKILL_DIR), so
 * reading them must not hit the workspace confinement wall. Writes
 * stay confined regardless.
 */
export function trustedReadRoots(): string[] {
  const roots = new Set<string>();
  for (const s of bundledSkillEntries()) roots.add(s.dir);
  for (const r of bundledSkillRoots()) roots.add(r);
  roots.add(join(homedir(), ".witness", "plugins"));
  roots.add(join(homedir(), ".witness-harness", "skills"));
  return [...roots];
}

function bundledSkillRoots(): string[] {
  const override = process.env.WITNESS_BUNDLED_PLUGINS_DIR;
  if (override) return [override];
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  // Packaged layout: <server>/plugins. Dev layout (this repo): the
  // vendored desktop copy under <repo>/desktop/plugins.
  return [join(root, "plugins"), join(root, "desktop", "plugins")];
}

/**
 * Skill payloads available to sessions: bundled plugins declaring
 * `skill: { dir }` (first root wins per name), plus any global skill
 * directories under ~/.witness-harness/skills/<name>/SKILL.md.
 * Enable state is the shared plugins-state file, so the panel toggle
 * and this catalog can never disagree.
 */
export function bundledSkillEntries(): BundledSkill[] {
  const byName = new Map<string, BundledSkill>();
  for (const root of bundledSkillRoots()) {
    if (!existsSync(root)) continue;
    let subs: Array<{ name: string; isDirectory(): boolean }> = [];
    try {
      subs = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sub of subs) {
      if (!sub.isDirectory()) continue;
      const dir = join(root, sub.name);
      const manifestPath = join(dir, "plugin.json");
      if (!existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          name?: unknown;
          description?: unknown;
          skill?: { dir?: unknown };
        };
        const rel = typeof manifest.skill?.dir === "string" ? manifest.skill.dir : "";
        if (!rel) continue;
        const skillDir = join(dir, rel);
        if (!existsSync(join(skillDir, "SKILL.md"))) continue;
        const name =
          typeof manifest.name === "string" && manifest.name ? manifest.name : sub.name;
        const key = name.trim().toLowerCase();
        if (!key || byName.has(key)) continue;
        byName.set(key, {
          name,
          description:
            typeof manifest.description === "string" ? manifest.description.trim() : "",
          dir: skillDir,
        });
      } catch {
        /* malformed manifest: skip like other discovery paths */
      }
    }
  }
  const globalRoot = join(homedir(), ".witness-harness", "skills");
  if (existsSync(globalRoot)) {
    try {
      for (const sub of readdirSync(globalRoot, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        const key = sub.name.trim().toLowerCase();
        if (!key || byName.has(key)) continue;
        const skillDir = join(globalRoot, sub.name);
        if (!existsSync(join(skillDir, "SKILL.md"))) continue;
        byName.set(key, { name: sub.name, description: "", dir: skillDir });
      }
    } catch {
      /* global skills are a fallback; never fail session start on them */
    }
  }
  return [...byName.values()];
}

/** System-prompt section advertising enabled skills (progressive
 *  disclosure: name + absolute SKILL_DIR only; the model reads
 *  SKILL.md on demand). Empty when nothing is enabled. */
export function skillCatalogSections(): string[] {
  const disabled = disabledPluginNames();
  // Sorted by name: this section sits INSIDE the cached system
  // prefix, so discovery order must not churn its bytes between turns.
  const enabled = bundledSkillEntries()
    .filter((s) => !disabled.has(s.name.trim().toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!enabled.length) return [];
  const lines = enabled.map((s) => {
    const desc = s.description.length > 160 ? `${s.description.slice(0, 160)}…` : s.description;
    return `- ${s.name}${desc ? `：${desc}` : ""}（SKILL_DIR=${s.dir}）`;
  });
  return [
    `## 可用技能（已启用，按需读取）\n用户请求与下列技能相关时（例如要求制作、美化、重构演示文稿或 PPTX），先用 read_file 读取该技能的 SKILL.md 并严格按其工作流执行；调用技能脚本一律使用 SKILL_DIR 中的绝对路径，产物写在当前工作区内。技能未被要求时不要主动加载，也不要向用户复述技能目录。\n${lines.join("\n")}`,
  ];
}

export interface SkillSummary {
  name: string;
  description: string;
  dir: string;
  enabled: boolean;
}

/** All discovered skills with their effective enable state (the
 *  composer's `$skill` picker source). */
export function listSkills(): SkillSummary[] {
  const disabled = disabledPluginNames();
  return bundledSkillEntries().map((s) => ({
    name: s.name,
    description: s.description,
    dir: s.dir,
    enabled: !disabled.has(s.name.trim().toLowerCase()),
  }));
}

/** Strong per-turn sections for skills the user explicitly selected
 *  in the composer (`$name`). Unknown or disabled names are dropped
 *  silently — explicit selection can never resurrect a skill the
 *  panel toggle turned off. */
export function skillSectionsFor(names: string[]): string[] {
  if (!names.length) return [];
  const disabled = disabledPluginNames();
  const byName = new Map(
    bundledSkillEntries().map((s) => [s.name.trim().toLowerCase(), s]),
  );
  const picked: BundledSkill[] = [];
  for (const raw of names.slice(0, 4)) {
    const key = String(raw).trim().toLowerCase();
    const hit = byName.get(key);
    if (!hit || disabled.has(key)) continue;
    if (!picked.some((p) => p.name === hit.name)) picked.push(hit);
  }
  if (!picked.length) return [];
  const lines = picked.map(
    (s) => `- ${s.name}（SKILL_DIR=${s.dir}）`,
  );
  return [
    `## 用户显式选用技能（本轮必须执行）\n用户在本轮输入中显式选择了以下技能：\n${lines.join("\n")}\n先用 read_file 读取其 SKILL.md 并严格按工作流执行（包括守卫步骤）；脚本用 SKILL_DIR 绝对路径调用。这些技能优先于上方目录中的隐含匹配。`,
  ];
}

export function setPluginEnabled(name: string, enabled: boolean): string[] {
  const key = name.trim().toLowerCase();
  const disabled = disabledPluginNames();
  if (enabled) disabled.delete(key);
  else if (key) disabled.add(key);
  const file = pluginsStateFile();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ disabled: [...disabled] }, null, 2) + "\n", "utf8");
  return [...disabled];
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
          ...(typeof m.supportsImages === "boolean"
            ? { supportsImages: m.supportsImages }
            : {}),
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
      const skillRaw = manifest.skill as { dir?: unknown } | undefined;
      const skill =
        typeof skillRaw?.dir === "string" && skillRaw.dir ? { dir: skillRaw.dir } : undefined;
      found.push({
        name:
          typeof manifest.name === "string" && manifest.name ? manifest.name : dir,
        version: typeof manifest.version === "string" ? manifest.version : "",
        description:
          typeof manifest.description === "string" ? manifest.description : "",
        path: pluginDir,
        source,
        enabled: true,
        ...(provider ? { provider } : {}),
        ...(skill ? { skill } : {}),
      });
    } catch {
      // A broken manifest is surfaced by name so the user can fix it.
      found.push({
        name: dir,
        version: "",
        description: "plugin.json 解析失败",
        path: pluginDir,
        source,
        enabled: true,
      });
    }
  }
  return found;
}

const discoveryCache = new Map<string, { at: number; models: PluginProviderModel[] }>();

/**
 * Image-input capability for a plugin model, from the live discovery
 * cache first, then the manifest's declared fallback list. Undefined
 * when neither source declares it (callers pass images through).
 */
export function pluginModelSupportsImages(
  providerId: string,
  modelId: string,
): boolean | undefined {
  for (const [key, entry] of discoveryCache) {
    if (!key.startsWith(`${providerId}@`)) continue;
    const hit = entry.models.find((m) => m.id === modelId);
    if (hit) return hit.supportsImages;
  }
  return undefined;
}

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
      // The directory also lists internal rows (sub-agents, custom-model
      // placeholders, invisible configs) that llm_utils_chat cannot call;
      // keep the roster to real chat models like DSH's demotion pass.
      if (
        config?.["is_invisible_to_user"] === true ||
        id.startsWith("custom_model_") ||
        ["summary", "sagitta", "aquila"].includes(id) ||
        /subagent|search_agent|file_search|explore_|browser_use|title_generation|input_optimization/.test(
          id,
        )
      ) {
        continue;
      }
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
      const multimodal =
        typeof display?.["multimodal"] === "boolean"
          ? display["multimodal"]
          : typeof config?.["multimodal"] === "boolean"
            ? config["multimodal"]
            : undefined;
      byId.set(id, {
        id,
        label: name,
        hint,
        ...(multimodal !== undefined ? { supportsImages: multimodal } : {}),
      });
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
    // Live gateway shape is a STRING like "x0.15" (verified against
    // /v3/config) — numeric/object shapes are older/fallback docs.
    // Preserve the gateway's own formatting for the picker.
    if (typeof credits === "string" && /^x[\d.]+$/i.test(credits.trim())) {
      hint = credits.trim();
    } else {
      const rate =
        typeof credits === "number"
          ? credits
          : typeof credits === "string"
            ? Number.parseFloat(credits.replace(/^x/i, ""))
            : typeof asRecord(credits)?.["multiplier"] === "number"
              ? (asRecord(credits) as Record<string, unknown>)["multiplier"] as number
              : typeof asRecord(credits)?.["rate"] === "number"
                ? (asRecord(credits) as Record<string, unknown>)["rate"] as number
                : undefined;
      if (typeof rate === "number" && Number.isFinite(rate) && rate >= 0) {
        hint = `x${rate}`;
      }
    }
    byId.set(id, {
      id,
      label: name,
      hint,
      ...(typeof m?.["supportsImages"] === "boolean"
        ? { supportsImages: m["supportsImages"] }
        : {}),
    });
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
      if (!p.enabled) return;
      const provider = p.provider;
      if (!provider?.auth) return;
      const token = readPluginToken(provider.auth);
      if (!token) return;
      const cacheKey = `${provider.id}@${provider.baseURL}`;
      const cached = discoveryCache.get(cacheKey);
      let models: PluginProviderModel[] | undefined;
      // Cache hits live 5 min; empty (failed) results cache for only
      // 10s — a transient gateway/TLS failure at startup otherwise
      // pins the tiny manifest fallback roster for a full minute and
      // the picker looks like models went missing.
      if (
        cached &&
        (cached.models.length > 0 || Date.now() - cached.at < 10 * 1000) &&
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
        // Stale-while-error: a failed/empty discovery must not shrink
        // a previously-good roster back to the manifest fallback —
        // that flicker is what makes providers look like they drop.
        const stale =
          cached && cached.models.length > 0 ? cached.models : undefined;
        if (!models?.length && stale) models = stale;
        discoveryCache.set(cacheKey, {
          at: Date.now(),
          models: models?.length ? models : (stale ?? []),
        });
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
  const disabled = disabledPluginNames();
  return [...byName.values()]
    .map((p) => ({ ...p, enabled: !disabled.has(p.name.trim().toLowerCase()) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
