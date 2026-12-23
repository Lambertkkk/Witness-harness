/**
 * User-level persistent model/provider configuration (~/.witness-harness/config.json)
 * and .env persistence helpers for interactive onboarding & custom OpenAI-compatible endpoints.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { globalHarnessDir } from "./prompt.js";
import type { Provider } from "./types.js";

export type EndpointPresetId =
  | Provider
  | "openai"
  | "openrouter"
  | "siliconflow"
  | "ollama"
  | "custom";

export type EndpointPreset = {
  id: EndpointPresetId;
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
};

export const ENDPOINT_PRESETS: Record<EndpointPresetId, EndpointPreset> = {
  deepseek: {
    id: "deepseek",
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
    id: "longcat",
    label: "LongCat (龙猫)",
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
    id: "opencode-go",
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
    id: "openai",
    label: "OpenAI",
    keyEnv: "OPENAI_API_KEY",
    defaultBaseURL: "https://api.openai.com/v1",
    defaultModel: "gpt-4o",
    contextWindow: 128_000,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "sk-proj-...",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    keyEnv: "OPENROUTER_API_KEY",
    defaultBaseURL: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    contextWindow: 200_000,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "sk-or-...",
    keyUrl: "https://openrouter.ai/keys",
  },
  siliconflow: {
    id: "siliconflow",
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
    id: "ollama",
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
  custom: {
    id: "custom",
    label: "自定义 OpenAI 兼容接口",
    keyEnv: "HARNESS_API_KEY",
    defaultBaseURL: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    contextWindow: 128_000,
    supportsReasoningEffort: false,
    supportsWebTools: false,
    keyHint: "sk-...",
    keyUrl: "",
  },
};

export type CustomModelProfile = {
  name: string;
  model: string;
  baseURL: string;
  apiKey?: string;
  apiKeyEnv?: string;
  contextWindow?: number;
  thinking?: boolean;
  provider?: Provider;
};

export type UserConfigFile = {
  defaultProvider?: Provider;
  defaultModel?: string;
  defaultProfile?: string;
  /** Stored API keys keyed by env var name (e.g. DEEPSEEK_API_KEY) or preset id. */
  keys?: Record<string, string>;
  /** Custom OpenAI-compatible model profiles. */
  profiles?: CustomModelProfile[];
};

export function userConfigPath(): string {
  return join(globalHarnessDir(), "config.json");
}

export function loadUserConfig(): UserConfigFile {
  const file = userConfigPath();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as UserConfigFile) : {};
  } catch {
    return {};
  }
}

export function saveUserConfig(data: UserConfigFile): string {
  const dir = globalHarnessDir();
  mkdirSync(dir, { recursive: true });
  const file = userConfigPath();
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  return file;
}

export function getUserProfile(
  name: string,
  userCfg?: UserConfigFile,
): CustomModelProfile | undefined {
  const cfg = userCfg ?? loadUserConfig();
  const key = name.trim().toLowerCase();
  return (cfg.profiles ?? []).find((p) => p.name.toLowerCase() === key);
}

export function upsertUserProfile(profile: CustomModelProfile): UserConfigFile {
  const cfg = loadUserConfig();
  const profiles = [...(cfg.profiles ?? [])];
  const idx = profiles.findIndex(
    (p) => p.name.toLowerCase() === profile.name.toLowerCase(),
  );
  if (idx >= 0) profiles[idx] = profile;
  else profiles.push(profile);
  const next: UserConfigFile = { ...cfg, profiles };
  saveUserConfig(next);
  return next;
}

export function removeUserProfile(name: string): boolean {
  const cfg = loadUserConfig();
  const profiles = cfg.profiles ?? [];
  const next = profiles.filter(
    (p) => p.name.toLowerCase() !== name.trim().toLowerCase(),
  );
  if (next.length === profiles.length) return false;
  const updated: UserConfigFile = {
    ...cfg,
    profiles: next,
    ...(cfg.defaultProfile?.toLowerCase() === name.trim().toLowerCase()
      ? { defaultProfile: undefined }
      : {}),
  };
  saveUserConfig(updated);
  return true;
}

/** Update or append KEY=VALUE in a .env file without clobbering existing entries. */
export function saveKeyToEnvFile(
  envPath: string,
  keyName: string,
  value: string,
): void {
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const lines = existing ? existing.split(/\r?\n/) : [];
  const lineValue = /[\s#"'`]/.test(value)
    ? `${keyName}="${value.replace(/"/g, '\\"')}"`
    : `${keyName}=${value}`;
  const re = new RegExp(`^\\s*(?:export\\s+)?${keyName}\\s*=`);
  let replaced = false;
  const out = lines.map((line) => {
    if (!replaced && re.test(line)) {
      replaced = true;
      return lineValue;
    }
    return line;
  });
  if (!replaced) {
    if (out.length && out[out.length - 1] !== "") out.push("");
    out.push(lineValue);
  }
  writeFileSync(envPath, out.join("\n").replace(/\n*$/, "\n"), "utf8");
}
