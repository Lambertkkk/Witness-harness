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
  /** Image-input capability when known (composer intake + wire gating). */
  supportsImages?: boolean;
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

function models(
  provider: string,
  rows: Array<[string, string] | [string, string, boolean]>,
): ModelOption[] {
  return rows.map(([id, hint, supportsImages]) => ({
    id,
    label: id,
    hint,
    provider,
    ...(supportsImages !== undefined ? { supportsImages } : {}),
  }));
}

/**
 * Image-input capability for the currently selected model, mirroring the
 * server's resolution: plugin catalog declaration first, then builtin
 * preset flags, then provider-family defaults. Undefined = unknown
 * (Composer lets the attachment through; the wire layer decides).
 */
export function modelSupportsImages(
  modelId: string,
  providerId: string,
  pluginPresets: ProviderPreset[],
): boolean | undefined {
  const plugin = pluginPresets.find((p) => p.id === providerId);
  const pluginModel = plugin?.models.find((m) => m.id === modelId);
  if (pluginModel?.supportsImages !== undefined) return pluginModel.supportsImages;
  const preset = PROVIDERS_FRONTEND.find((p) => p.id === providerId);
  const builtin = preset?.models.find((m) => m.id === modelId);
  if (builtin?.supportsImages !== undefined) return builtin.supportsImages;
  // Direct DeepSeek backend is V4.1-Flash-1214 (vision officially
  // supported on deepseek-flash; legacy ids stay text-only).
  if (providerId === "deepseek") {
    return modelId === "deepseek-flash" || modelId.toLowerCase().includes("1214")
      ? true
      : undefined;
  }
  if (providerId === "longcat") return false;
  if (providerId === "openai") {
    return /^gpt-(4o|4\.1|5|chatgpt)/i.test(modelId) || undefined;
  }
  return undefined;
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
      { id: "deepseek-flash", label: "deepseek-v4.1-flash", hint: "快速", provider: "deepseek", supportsImages: true },
      ...models("deepseek", [
        ["deepseek-v4-pro", "更强推理", false],
        ["deepseek-reasoner", "思考模式", false],
        ["deepseek-chat", "V3.2 非思考", false],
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
    models: models("longcat", [["LongCat-2.5", "长上下文", false]]),
  },
  {
    id: "opencode-go",
    label: "OpenCode Go",
    baseURL: "https://opencode.ai/inference/go/openai/v1",
    keyEnv: "OPENCODE_API_KEY",
    keyHint: "oc_sk_...",
    keyUrl: "https://opencode.ai/console",
    models: models("opencode-go", [
      ["deepseek-v4.1-flash", "默认 · 多模态", true],
      ["deepseek-v4-pro", "更强推理", false],
      ["kimi-k3.1-pro", "多模态", true],
      ["kimi-k3", "多模态", true],
      ["glm-5.4", "多模态", true],
      ["glm-5.3-flash", "快速 · 多模态", true],
      ["qwen3.8-max", "多模态", true],
      ["minimax-m4", "多模态", true],
      ["longcat-2.5", "多模态", true],
      ["step-5", "多模态", true],
      ["mimo-v2.6-pro", "多模态", true],
    ]),
  },
  {
    id: "openai",
    label: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    keyEnv: "OPENAI_API_KEY",
    keyHint: "sk-proj-...",
    keyUrl: "https://platform.openai.com/api-keys",
    models: models("openai", [
      ["gpt-5", "旗舰", true],
      ["gpt-5-mini", "均衡", true],
      ["gpt-4.1", "稳定", true],
      ["gpt-4.1-mini", "快速", true],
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
      ["anthropic/claude-sonnet-4.5", "Claude", true],
      ["google/gemini-2.5-pro", "Gemini", true],
      ["openai/gpt-5-mini", "GPT-5 Mini", true],
      ["deepseek/deepseek-chat-v3.1", "DeepSeek", false],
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
      ["Qwen/Qwen2.5-Coder-32B-Instruct", "代码", false],
      ["Qwen/Qwen3-Coder-480B-A22B-Instruct", "代码旗舰", false],
      ["deepseek-ai/DeepSeek-V3", "DeepSeek V3", false],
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
      ["qwen2.5-coder:14b", "本地代码", false],
      ["qwen3-coder:30b", "本地代码", false],
      ["deepseek-r1:14b", "本地推理", false],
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

export interface PermissionOption {
  id: string;
  label: string;
  hint: string;
}

export const PERMISSIONS: PermissionOption[] = [
  { id: "chat", label: "Chat", hint: "只读，命令受限" },
  { id: "agent", label: "Agent", hint: "可写工作区，命令需确认（非系统沙箱）" },
  { id: "full", label: "Full Access", hint: "无限制，含危险命令" },
];

/**
 * Prompt modes. The ONLY difference between minimal and expert is the
 * system prompt: expert adds the server-side EXPERT_SECTION (严谨
 * 执行准则); tools, permissions and models are untouched. Minimal is
 * the historical default and stays byte-identical when no mode sent.
 */
export const MODES: PermissionOption[] = [
  { id: "minimal", label: "极简", hint: "默认提示词" },
  { id: "expert", label: "专家", hint: "严谨执行准则" },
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
export const DEFAULT_MODE_ID = "minimal";

/** A persisted "always allow" rule as returned by the server policy. */
export interface ApprovalRule {
  key: string;
  name: string;
  family: string;
  addedAt: string;
}

/** Per-provider custom baseURL slots: switching providers must not
 *  discard the other provider's saved endpoint (the single-slot
 *  prefs value is overwritten on every provider switch). */
export function getProviderBaseURL(providerId: string): string {
  try {
    return localStorage.getItem(`witness:base-url:${providerId}`) ?? "";
  } catch {
    return "";
  }
}

export function setProviderBaseURL(providerId: string, url: string): void {
  try {
    const trimmed = url.trim();
    if (trimmed) localStorage.setItem(`witness:base-url:${providerId}`, trimmed);
    else localStorage.removeItem(`witness:base-url:${providerId}`);
  } catch {
    /* storage may be unavailable */
  }
}

const ENC_PREFIX = "enc:v1:";

/**
 * API keys are stored locally per provider, encrypted at rest via the
 * main process's safeStorage (DPAPI on Windows) since plaintext in
 * localStorage was one XSS away from full disclosure. Legacy
 * plaintext values are returned as-is and migrated in the background.
 */
const migrationAttempted = new Set<string>();

export function getApiKey(providerId: string): string {
  try {
    const storageKey = `witness:api-key:${providerId}`;
    const raw = localStorage.getItem(storageKey) ?? "";
    if (!raw) return "";
    if (!raw.startsWith(ENC_PREFIX)) {
      // Legacy plaintext: migrate once per provider per session. If
      // the encryptor is unavailable the attempt is remembered too —
      // otherwise every read re-fires the migration forever.
      if (!migrationAttempted.has(providerId)) {
        migrationAttempted.add(providerId);
        void window.witness
          ?.encryptSecret?.(raw)
          .then((enc) => {
            if (enc) {
              try {
                if (localStorage.getItem(storageKey) === raw)
                  localStorage.setItem(storageKey, enc);
              } catch {
                /* storage may be unavailable */
              }
            }
          })
          .catch(() => {});
      }
      return raw;
    }
    const plain = window.witness?.decryptSecretSync?.(raw.slice(ENC_PREFIX.length));
    return typeof plain === "string" ? plain : "";
  } catch {
    return "";
  }
}

/** True when a stored key exists but cannot be decrypted (e.g. the
 *  OS account changed since it was encrypted). Settings must treat
 *  this as "key present but unreadable", never as "no key" — saving
 *  an empty draft would otherwise silently delete the stored key. */
export function apiKeyDecryptFailed(providerId: string): boolean {
  try {
    const raw = localStorage.getItem(`witness:api-key:${providerId}`) ?? "";
    if (!raw.startsWith(ENC_PREFIX)) return false;
    const plain = window.witness?.decryptSecretSync?.(raw.slice(ENC_PREFIX.length));
    return typeof plain !== "string";
  } catch {
    return false;
  }
}

const encryptSeqByProvider = new Map<string, number>();

/**
 * Persist a key. Returns true when stored (or cleared), false when
 * the OS encryptor is unavailable — in that case NOTHING is written:
 * silently falling back to plaintext in the same key space both
 * exposes the secret on disk and makes every later read re-trigger
 * the legacy-plaintext migration. Callers must surface the false.
 */
export function setApiKey(providerId: string, key: string): Promise<boolean> {
  const trimmed = key.trim();
  // Sequence guard: a clear/retype racing the async encrypt must not
  // resurrect the previous value.
  const seq = (encryptSeqByProvider.get(providerId) ?? 0) + 1;
  encryptSeqByProvider.set(providerId, seq);
  const storageKey = `witness:api-key:${providerId}`;
  if (!trimmed) {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* storage may be unavailable */
    }
    return Promise.resolve(true);
  }
  // Encrypt BEFORE writing: the plaintext never touches
  // localStorage at all (the previous write-plaintext-then-encrypt
  // flow left a plaintext window).
  return (async () => {
    let stored: string | null = null;
    try {
      stored = (await window.witness?.encryptSecret?.(trimmed).catch(() => null)) ?? null;
    } catch {
      stored = null;
    }
    if (encryptSeqByProvider.get(providerId) !== seq) return false;
    if (!stored) return false;
    try {
      localStorage.setItem(storageKey, stored);
      return true;
    } catch {
      return false;
    }
  })();
}
