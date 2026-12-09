/**
 * Model/provider catalog for the desktop shell.
 *
 * Mirrors the harness server's provider presets (core/config.ts PROVIDERS +
 * core/models.ts CATALOG): ids here are the official API ids the server
 * sends verbatim. "custom" is an OpenAI-compatible endpoint the user
 * configures (base URL + key + model id) in Settings.
 */
export interface ModelOption {
  id: string;
  label: string;
  hint: string;
  provider: string;
}

export interface ProviderPreset {
  id: string;
  label: string;
  baseURL: string;
  keyEnv: string;
  keyHint: string;
  keyUrl: string;
  models: ModelOption[];
  /** Plugin providers only: a local login file is currently usable. */
  authAvailable?: boolean;
}

function models(provider: string, rows: Array<[string, string]>): ModelOption[] {
  return rows.map(([id, hint]) => ({ id, label: id, hint, provider }));
}

export const PROVIDERS_FRONTEND: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseURL: "https://api.deepseek.com",
    keyEnv: "DEEPSEEK_API_KEY",
    keyHint: "sk-...",
    keyUrl: "https://platform.deepseek.com/api_keys",
    // Wire id is deepseek-flash (the API rejects the display name);
    // deepseek-v4.1-flash is the user-facing label only.
    models: [
      { id: "deepseek-flash", label: "deepseek-v4.1-flash", hint: "快速", provider: "deepseek" },
      ...models("deepseek", [
        ["deepseek-v4-pro", "更强推理"],
        ["deepseek-reasoner", "思考模式"],
        ["deepseek-chat", "V3.2 非思考"],
      ]),
    ],
  },
  {
    id: "longcat",
    label: "LongCat (龙猫)",
    baseURL: "https://api.longcat.chat/openai/v1",
    keyEnv: "LONGCAT_API_KEY",
    keyHint: "ak_...",
    keyUrl: "https://longcat.chat/platform/api_keys",
    models: models("longcat", [["LongCat-2.5", "长上下文"]]),
  },
  {
    id: "openai",
    label: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    keyEnv: "OPENAI_API_KEY",
    keyHint: "sk-proj-...",
    keyUrl: "https://platform.openai.com/api-keys",
    models: models("openai", [
      ["gpt-5", "旗舰"],
      ["gpt-5-mini", "均衡"],
      ["gpt-4.1", "稳定"],
      ["gpt-4.1-mini", "快速"],
    ]),
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseURL: "https://openrouter.ai/api/v1",
    keyEnv: "OPENROUTER_API_KEY",
    keyHint: "sk-or-...",
    keyUrl: "https://openrouter.ai/keys",
    models: models("openrouter", [
      ["anthropic/claude-sonnet-4.5", "Claude"],
      ["google/gemini-2.5-pro", "Gemini"],
      ["openai/gpt-5-mini", "GPT-5 Mini"],
      ["deepseek/deepseek-chat-v3.1", "DeepSeek"],
    ]),
  },
  {
    id: "siliconflow",
    label: "SiliconFlow (硅基流动)",
    baseURL: "https://api.siliconflow.cn/v1",
    keyEnv: "SILICONFLOW_API_KEY",
    keyHint: "sk-...",
    keyUrl: "https://cloud.siliconflow.cn/account/ak",
    models: models("siliconflow", [
      ["Qwen/Qwen2.5-Coder-32B-Instruct", "代码"],
      ["Qwen/Qwen3-Coder-480B-A22B-Instruct", "代码旗舰"],
      ["deepseek-ai/DeepSeek-V3", "DeepSeek V3"],
    ]),
  },
  {
    id: "ollama",
    label: "Ollama (本地模型)",
    baseURL: "http://127.0.0.1:11434/v1",
    keyEnv: "OLLAMA_API_KEY",
    keyHint: "ollama (可直接回车)",
    keyUrl: "http://127.0.0.1:11434",
    models: models("ollama", [
      ["qwen2.5-coder:14b", "本地代码"],
      ["qwen3-coder:30b", "本地代码"],
      ["deepseek-r1:14b", "本地推理"],
    ]),
  },
  {
    id: "custom",
    label: "自定义兼容接口",
    baseURL: "https://api.openai.com/v1",
    keyEnv: "HARNESS_API_KEY",
    keyHint: "sk-...",
    keyUrl: "",
    models: [],
  },
];

export const MODELS: ModelOption[] = PROVIDERS_FRONTEND.flatMap((p) => p.models);

export function providerOfModel(modelId: string): ProviderPreset | undefined {
  return PROVIDERS_FRONTEND.find((p) => p.models.some((m) => m.id === modelId));
}

export interface PermissionOption {
  id: string;
  label: string;
  hint: string;
}

export const PERMISSIONS: PermissionOption[] = [
  { id: "chat", label: "Chat", hint: "只读" },
  { id: "agent", label: "Agent", hint: "可写工作区" },
  { id: "full", label: "Full Access", hint: "无限制" },
];

export const REASONING_LEVELS = [
  { id: "low", label: "低" },
  { id: "medium", label: "中" },
  { id: "high", label: "高" },
  { id: "max", label: "极高" },
] as const;

export const DEFAULT_MODEL_ID = "deepseek-flash";
export const DEFAULT_PROVIDER_ID = "deepseek";
export const DEFAULT_PERMISSION_ID = "agent";
export const DEFAULT_REASONING_ID = "high";

/** A persisted "always allow" rule as returned by the server policy. */
export interface ApprovalRule {
  key: string;
  name: string;
  family: string;
  addedAt: string;
}

/** API keys are stored locally per provider (never sent anywhere but the provider endpoint). */
export function getApiKey(providerId: string): string {
  try {
    return localStorage.getItem(`witness:api-key:${providerId}`) ?? "";
  } catch {
    return "";
  }
}

export function setApiKey(providerId: string, key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) localStorage.setItem(`witness:api-key:${providerId}`, trimmed);
    else localStorage.removeItem(`witness:api-key:${providerId}`);
  } catch {
    /* storage may be unavailable */
  }
}
