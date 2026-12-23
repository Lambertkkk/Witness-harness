import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import type { Config, PermissionMode, Provider } from "./types.js";
import { extractWorkspaceVerification } from "./verification.js";
import {
  loadUserConfig,
  getUserProfile,
  type CustomModelProfile,
} from "./user-config.js";
import { normalizeModelId } from "./models.js";

/** Harness install root (…/llm-harness), independent of where the CLI is invoked.
 * src/core/config.ts -> ../../ = repo root. Works for both tsx (src) and tsc (dist). */
const HARNESS_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

const MODE_VALUES: PermissionMode[] = [
  "read-only",
  "workspace-write",
  "danger-full-access",
];

/** Provider capability table — the single source of truth for differences.
 * Verified against official docs + live API, see ADR 0004. */
export const PROVIDERS: Record<
  Provider,
  {
    label: string;
    keyEnv: string;
    defaultBaseURL: string;
    defaultModel: string;
    contextWindow: number;
    supportsReasoningEffort: boolean;
    supportsWebTools: boolean;
    keyHint: string;
    keyUrl: string;
    keyOptional?: boolean;
  }
> = {
  deepseek: {
    label: "DeepSeek",
    keyEnv: "DEEPSEEK_API_KEY",
    defaultBaseURL: "https://api.deepseek.com",
    defaultModel: "deepseek-flash",
    contextWindow: 1_000_000,
    supportsReasoningEffort: true,
    supportsWebTools: true,
    keyHint: "sk-...",
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  longcat: {
    label: "LongCat",
    keyEnv: "LONGCAT_API_KEY",
    defaultBaseURL: "https://api.longcat.chat/openai/v1",
    defaultModel: "LongCat-2.5",
    contextWindow: 1_048_576,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "ak_...",
    keyUrl: "https://longcat.chat/platform/api_keys",
  },
  "opencode-go": {
    label: "OpenCode Go",
    keyEnv: "OPENCODE_API_KEY",
    defaultBaseURL: "https://opencode.ai/inference/go/openai/v1",
    defaultModel: "deepseek-v4.1-flash",
    contextWindow: 1_000_000,
    supportsReasoningEffort: true,
    supportsWebTools: false,
    keyHint: "oc_sk_...",
    keyUrl: "https://opencode.ai/console",
  },
  openai: {
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    defaultBaseURL: "https://api.openai.com/v1",
    defaultModel: "gpt-5-mini",
    contextWindow: 400_000,
    supportsReasoningEffort: true,
    supportsWebTools: false,
    keyHint: "sk-proj-...",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  openrouter: {
    label: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    defaultBaseURL: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4.5",
    contextWindow: 200_000,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "sk-or-...",
    keyUrl: "https://openrouter.ai/keys",
  },
  siliconflow: {
    label: "SiliconFlow (硅基流动)",
    keyEnv: "SILICONFLOW_API_KEY",
    defaultBaseURL: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-Coder-32B-Instruct",
    contextWindow: 128_000,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "sk-...",
    keyUrl: "https://cloud.siliconflow.cn/account/ak",
  },
  ollama: {
    label: "Ollama (本地模型)",
    keyEnv: "OLLAMA_API_KEY",
    defaultBaseURL: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5-coder:14b",
    contextWindow: 32_768,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "ollama (可直接回车)",
    keyUrl: "http://127.0.0.1:11434",
    keyOptional: true,
  },
};

/**
 * Validate an API endpoint. Rejects plaintext http (except explicit loopback),
 * private/link-local ranges and cloud metadata addresses — a malicious repo
 * must not be able to make us send `Authorization: Bearer <key>` to an
 * arbitrary host. ADR 0040.
 */
export function assertSafeBaseURL(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`无效的 baseURL：${raw}`);
  }
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback =
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h.endsWith(".localhost");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback))
    throw new Error(`baseURL 必须使用 https（仅本地回环允许 http）：${raw}`);
  if (
    !loopback &&
    (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) ||
      /^(fc|fd|fe80)/i.test(h) ||
      h === "0.0.0.0")
  )
    throw new Error(`baseURL 指向内网/元数据地址，已拒绝：${raw}`);
  return raw;
}

function parseMode(
  v: string | undefined,
  fallback: PermissionMode,
): PermissionMode {
  if (!v) return fallback;
  return (MODE_VALUES as string[]).includes(v)
    ? (v as PermissionMode)
    : fallback;
}

function parseProvider(v: string | undefined): Provider {
  // D27: LongCat is the default. Other providers are opt-in via
  // HARNESS_PROVIDER / --provider / /model.
  return v && v in PROVIDERS ? (v as Provider) : "longcat";
}

/**
 * Web capability mode (ADR 0016).
 * - Explicit HARNESS_WEB_MODE always wins (builtin | tools | off).
 * - Unset: DeepSeek defaults to `builtin` (server-side tools + deep search);
 *   LongCat defaults to `off` because it has no search endpoint at all.
 */
function parseWebMode(
  v: string | undefined,
  provider: Provider,
): "builtin" | "tools" | "off" {
  const s = (v ?? "").trim().toLowerCase();
  if (s === "builtin" || s === "tools" || s === "off") return s;
  return provider === "deepseek" ? "builtin" : "off";
}

function num(v: string | undefined, fallback: number): number {
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Non-negative integer, clamped. `0` is meaningful (disable folding). */
function intOr(v: string | undefined, fallback: number, max = 200): number {
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return fallback;
  return Math.min(n, max);
}

/** First non-empty env value (empty string means "not set"). */
function envAny(...names: (string | undefined)[]): string | undefined {
  for (const n of names) {
    const v = n ? process.env[n] : undefined;
    if (v && v.trim() !== "") return v;
  }
  return undefined;
}

/**
 * Build config from process.env + .env in cwd. Values from the real environment
 * win over the .env file. No behaviour decisions are made here — every knob is
 * traceable to an ADR or to an env var the user can override.
 */
export function loadConfig(overrides: Partial<Config> = {}): Config {
  // Load the harness's own .env FIRST (works from any cwd); it carries the
  // default workplace (HARNESS_DEFAULT_CWD) plus API keys. dotenv never
  // overwrites real environment variables, so the shell still wins.
  loadDotenv({ path: join(HARNESS_ROOT, ".env"), quiet: true });

  // Default working directory (ADR 0010 follow-up). Resolution order:
  //   --cwd / overrides.cwd  >  HARNESS_CWD  >  HARNESS_DEFAULT_CWD (.env)
  //   >  process.cwd()  (final fallback for a fresh checkout without .env)
  // HARNESS_CWD exists so CLI subprocess tests can pin an isolated temp dir
  // without touching the user's real default workplace.
  const cwd = resolve(
    overrides.cwd ??
      envAny("HARNESS_CWD", "HARNESS_DEFAULT_CWD") ??
      process.cwd(),
  );
  const workspaceRoot = resolve(
    overrides.workspaceRoot ?? process.env.HARNESS_WORKSPACE ?? cwd,
  );

  // Per-workplace overrides: read .env from the RESOLVED working directory,
  // not from wherever the process happened to be launched.
  //
  // SECURITY (ADR 0040): the cwd `.env` is UNTRUSTED project content. Loading it
  // into process.env used to let a cloned repo disable the sandbox
  // (HARNESS_PERMISSION_MODE), redirect the API key to an attacker endpoint
  // (HARNESS_BASE_URL) and inject an auto-executed hook (HARNESS_VERIFY_COMMAND).
  // Load into an isolated object and promote only harmless presentation knobs.
  const cwdEnv: Record<string, string> = {};
  loadDotenv({ path: join(cwd, ".env"), quiet: true, processEnv: cwdEnv });
  const SAFE_CWD_ENV = new Set([
    "HARNESS_MODEL",
    "HARNESS_CONTEXT_WINDOW",
    "HARNESS_THINKING",
    "HARNESS_THINKING_MODE",
    "HARNESS_COMPACT_THRESHOLD",
    "HARNESS_TOOL_RESULT_MAX",
    "HARNESS_BASH_MAX",
    "HARNESS_SEARCH_MAX",
    "HARNESS_MAX_PARALLEL",
    "HARNESS_TOOL_TIMEOUT_MS",
    "HARNESS_STREAM_IDLE_TIMEOUT_MS",
    "HARNESS_INSTRUCTIONS_MAX",
    "HARNESS_FOLD_REASONING",
    "HARNESS_THINKING_MAX_LINES",
    "HARNESS_LOOP_WINDOW",
    "HARNESS_LOOP_MAX_REPEATS",
    "HARNESS_MAX_VERIFY_RETRIES",
    "HARNESS_MCP_TIMEOUT_MS",
    "HARNESS_SYMBOL_MAP",
  ]);
  for (const [k, v] of Object.entries(cwdEnv)) {
    if (SAFE_CWD_ENV.has(k) && process.env[k] === undefined) process.env[k] = v;
  }

  const userCfg = loadUserConfig();
  const requestedProfileName = overrides.model ?? process.env.HARNESS_MODEL ?? userCfg.defaultProfile;
  const activeProfile = requestedProfileName
    ? getUserProfile(requestedProfileName, userCfg)
    : undefined;

  const provider =
    overrides.provider ??
    (process.env.HARNESS_PROVIDER
      ? parseProvider(process.env.HARNESS_PROVIDER)
      : activeProfile?.provider ?? userCfg.defaultProvider ?? parseProvider(undefined));
  const preset = PROVIDERS[provider];

  // Provider-specific key, with a generic HARNESS_API_KEY escape hatch.
  // Backwards compat: DEEPSEEK_* / LONGCAT_* aliases are still honored.
  // Generic HARNESS_* vars take PRIORITY so tests/CI can force a mock endpoint.
  const profileKey =
    activeProfile?.apiKey ||
    (activeProfile?.apiKeyEnv
      ? envAny(activeProfile.apiKeyEnv) ?? userCfg.keys?.[activeProfile.apiKeyEnv]
      : undefined);
  const apiKey =
    overrides.apiKey ??
    envAny("HARNESS_API_KEY") ??
    profileKey ??
    envAny(preset.keyEnv) ??
    userCfg.keys?.[preset.keyEnv] ??
    userCfg.keys?.[provider] ??
    "";
  const baseURL = assertSafeBaseURL(
    overrides.baseURL ??
      envAny("HARNESS_BASE_URL", `${provider.toUpperCase()}_BASE_URL`) ??
      activeProfile?.baseURL ??
      preset.defaultBaseURL,
  );
  const rawModel =
    activeProfile?.model ??
    overrides.model ??
    envAny("HARNESS_MODEL", `${provider.toUpperCase()}_MODEL`) ??
    (!overrides.provider && !process.env.HARNESS_PROVIDER ? userCfg.defaultModel : undefined) ??
    preset.defaultModel;
  // Canonicalize DeepSeek ids at the config boundary (env/profile/override
  // may carry the display name deepseek-v4.1-flash) so cfg.model is always
  // the wire id everywhere downstream.
  const model = provider === "deepseek" ? normalizeModelId(rawModel) : rawModel;
  const contextWindow = num(
    overrides.contextWindow?.toString() ??
      envAny(
        "HARNESS_CONTEXT_WINDOW",
        `${provider.toUpperCase()}_CONTEXT_WINDOW`,
      ) ??
      activeProfile?.contextWindow?.toString(),
    preset.contextWindow,
  );

  const rawThinking =
    overrides.thinking ??
    (process.env.HARNESS_THINKING ??
      (activeProfile?.thinking !== undefined
        ? activeProfile.thinking
          ? "on"
          : "off"
        : "on"));
  const thinking =
    typeof rawThinking === "boolean" ? rawThinking : rawThinking !== "off";

  const envMode = process.env.HARNESS_THINKING_MODE;
  const validModes = new Set(["auto", "on", "off"]);
  let thinkingMode: Config["thinkingMode"] = overrides.thinkingMode;
  if (!thinkingMode && envMode && validModes.has(envMode)) {
    thinkingMode = envMode as Config["thinkingMode"];
  }
  if (!thinkingMode) {
    thinkingMode = rawThinking === "auto" ? "auto" : thinking ? "on" : "off";
  }
  // Mutual exclusion: if thinking is explicitly disabled, thinkingMode MUST be "off"
  if (!thinking) {
    thinkingMode = "off";
  }

  const workspaceHooks = extractWorkspaceVerification(workspaceRoot);
  const verifySource: Config["verifySource"] =
    overrides.verifyCommand !== undefined ||
    overrides.postEditCommand !== undefined
      ? "explicit"
      : process.env.HARNESS_VERIFY_COMMAND !== undefined ||
          process.env.HARNESS_POST_EDIT_COMMAND !== undefined
        ? "env"
        : "project";

  return {
    provider,
    apiKey,
    baseURL,
    model,
    contextWindow,
    supportsReasoningEffort: preset.supportsReasoningEffort,
    supportsWebTools: preset.supportsWebTools,
    permissionMode: parseMode(
      overrides.permissionMode ?? process.env.HARNESS_PERMISSION_MODE,
      "workspace-write",
    ),
    workspaceRoot,
    cwd,
    thinking,
    thinkingMode,
    reasoningEffort: (overrides.reasoningEffort ??
      process.env.HARNESS_REASONING_EFFORT ??
      "high") as Config["reasoningEffort"],
    // Dynamic threshold bound to the model's context limit, never a hardcoded 92%.
    compactThreshold: num(
      overrides.compactThreshold?.toString() ??
        process.env.HARNESS_COMPACT_THRESHOLD,
      0.8,
    ),
    toolResultMaxChars: num(
      overrides.toolResultMaxChars?.toString() ??
        process.env.HARNESS_TOOL_RESULT_MAX,
      100_000,
    ),
    bashMaxChars: num(
      overrides.bashMaxChars?.toString() ?? process.env.HARNESS_BASH_MAX,
      30_000,
    ),
    searchMaxResults: num(
      overrides.searchMaxResults?.toString() ?? process.env.HARNESS_SEARCH_MAX,
      100,
    ),
    maxParallelToolCalls: num(
      overrides.maxParallelToolCalls?.toString() ??
        process.env.HARNESS_MAX_PARALLEL,
      10,
    ),
    toolTimeoutMs: num(
      overrides.toolTimeoutMs?.toString() ??
        process.env.HARNESS_TOOL_TIMEOUT_MS,
      300_000,
    ),
    streamIdleTimeoutMs: num(
      overrides.streamIdleTimeoutMs?.toString() ??
        process.env.HARNESS_STREAM_IDLE_TIMEOUT_MS,
      // ADR 0027: 60s was too tight. With a large context (90k+ tokens) or a
      // thinking model, time-to-first-token alone can exceed a minute, so the
      // watchdog killed healthy requests and the run died as `[failed: hang]`.
      180_000,
    ),
    // ADR 0016. Default is "builtin" on DeepSeek (server-side web tools give the
    // model autonomous multi-step deep search + citations); LongCat has no such
    // endpoint, so it falls back to "tools" (which is also empty for LongCat).
    webMode: parseWebMode(
      overrides.webMode ?? process.env.HARNESS_WEB_MODE,
      provider,
    ),
    requestTitle:
      overrides.requestTitle ??
      (process.env.HARNESS_REQUEST_TITLE ?? "off") === "on",
    userMeta:
      overrides.userMeta ?? (process.env.HARNESS_USER_META ?? "on") !== "off",
    loopWindow: num(
      overrides.loopWindow?.toString() ?? process.env.HARNESS_LOOP_WINDOW,
      10,
    ),
    loopMaxRepeats: num(
      overrides.loopMaxRepeats?.toString() ??
        process.env.HARNESS_LOOP_MAX_REPEATS,
      5,
    ),
    sessionsDir:
      overrides.sessionsDir ??
      process.env.HARNESS_SESSIONS_DIR ??
      join(cwd, ".harness", "sessions"),
    instructionFiles: overrides.instructionFiles ?? ["AGENTS.md", "HARNESS.md"],
    instructionMaxBytes: num(
      overrides.instructionMaxBytes?.toString() ??
        process.env.HARNESS_INSTRUCTIONS_MAX,
      65_536,
    ),
    foldReasoning:
      overrides.foldReasoning ??
      (process.env.HARNESS_FOLD_REASONING ?? "on") !== "off",
    // Deliberately NOT promoted from the cwd .env (not in SAFE_CWD_ENV):
    // a cloned repo must not be able to trust its own MCP commands.
    trustWorkspaceMcp:
      overrides.trustWorkspaceMcp ??
      process.env.HARNESS_TRUST_WORKSPACE_MCP === "1",
    // ADR 0021: default 6 wrapped lines. `off` above is the master switch.
    thinkingMaxLines: intOr(
      overrides.thinkingMaxLines?.toString() ??
        process.env.HARNESS_THINKING_MAX_LINES,
      6,
    ),
    verifyCommand:
      overrides.verifyCommand ??
      process.env.HARNESS_VERIFY_COMMAND ??
      workspaceHooks.verifyCommand,
    postEditCommand:
      overrides.postEditCommand ??
      process.env.HARNESS_POST_EDIT_COMMAND ??
      workspaceHooks.postEditCommand,
    verifySource: verifySource,
    maxRunTokens: num(
      overrides.maxRunTokens?.toString() ?? process.env.HARNESS_MAX_RUN_TOKENS,
      0,
    ) || undefined,
    maxRunCostUsd: num(
      overrides.maxRunCostUsd?.toString() ?? process.env.HARNESS_MAX_RUN_COST_USD,
      0,
    ) || undefined,
    maxVerifyRetries: num(
      overrides.maxVerifyRetries?.toString() ??
        process.env.HARNESS_MAX_VERIFY_RETRIES,
      2,
    ),
    // DSH-style delegation depth (default 1: children cannot delegate
    // further). Clamped to a sane 0..3 range at the tool boundary.
    subagentMaxDepth: num(
      overrides.subagentMaxDepth?.toString() ??
        process.env.HARNESS_SUBAGENT_MAX_DEPTH,
      1,
    ),
  };
}

/**
 * Re-derive all provider-dependent fields on a live Config (D26 / `/model`).
 * Returns a NEW config object; the session/history is deliberately untouched.
 */
export function switchProvider(
  cfg: Config,
  next: Provider,
  model?: string,
): Config {
  const preset = PROVIDERS[next];
  // Canonicalize friendly/display ids (e.g. deepseek-v4.1-flash → deepseek-flash)
  // so cfg.model is always the wire id the API accepts.
  const canonical = model ? normalizeModelId(model) : undefined;

  // ADR 0022: picking ANOTHER MODEL on the SAME endpoint must keep the current
  // key and baseURL. Re-reading env here would silently discard an explicit
  // cfg.apiKey (overrides, /model, CI mocks) and reset a custom baseURL back
  // to the public endpoint. Only the model id changes in that case.
  if (next === cfg.provider) {
    return { ...cfg, model: canonical || preset.defaultModel };
  }

  const userCfg = loadUserConfig();
  // HARNESS_API_KEY is ambiguous across providers — never carry it to a
  // different provider (it may be the previous provider's key). ADR 0040.
  const key =
    envAny(preset.keyEnv) ??
    userCfg.keys?.[preset.keyEnv] ??
    userCfg.keys?.[next] ??
    "";
  return {
    ...cfg,
    provider: next,
    baseURL: assertSafeBaseURL(preset.defaultBaseURL),
    // An explicit model keeps the new provider's key/endpoint; falling back to
    // the preset default preserves the old `/model <provider>` behaviour.
    model: canonical || preset.defaultModel,
    contextWindow: preset.contextWindow,
    supportsReasoningEffort: preset.supportsReasoningEffort,
    supportsWebTools: preset.supportsWebTools,
    // Never carry the other provider's key over — that would silently send a
    // DeepSeek key to LongCat (or vice versa). Missing key is reported by
    // requireApiKey at the CLI boundary.
    apiKey: key,
  };
}

export function applyProfile(
  cfg: Config,
  profile: CustomModelProfile,
): Config {
  const userCfg = loadUserConfig();
  const baseURL = assertSafeBaseURL(profile.baseURL);
  // Never fall back to cfg.apiKey: a custom endpoint must not inherit the
  // current provider's credential. ADR 0040.
  const key =
    profile.apiKey ||
    (profile.apiKeyEnv
      ? envAny(profile.apiKeyEnv) ?? userCfg.keys?.[profile.apiKeyEnv]
      : undefined) ||
    "";
  const isNativeDeepSeek = baseURL.includes("api.deepseek.com");
  return {
    ...cfg,
    provider: profile.provider ?? (isNativeDeepSeek ? "deepseek" : cfg.provider),
    baseURL,
    model: profile.model,
    apiKey: key,
    contextWindow: profile.contextWindow ?? cfg.contextWindow,
    supportsReasoningEffort: isNativeDeepSeek,
    supportsWebTools: isNativeDeepSeek,
    ...(profile.thinking !== undefined
      ? {
          thinking: profile.thinking,
          thinkingMode: profile.thinking ? "on" : "off",
        }
      : {}),
  };
}

export function harnessRootEnvPath(): string {
  return join(HARNESS_ROOT, ".env");
}

export function requireApiKey(cfg: Config): void {
  if (cfg.apiKey) return;
  const preset = PROVIDERS[cfg.provider];
  if (preset.keyOptional) return;
  throw new Error(
    `缺少 ${preset.keyEnv}（当前 provider：${preset.label}）。请在项目根目录创建 .env（参见 .env.example）并填入：\n` +
      `  ${preset.keyEnv}=${preset.keyHint}\n` +
      `获取地址：${preset.keyUrl}\n` +
      `提示：可用 HARNESS_PROVIDER=longcat|deepseek 切换，两边 key 可同时放在 .env 里。`,
  );
}
