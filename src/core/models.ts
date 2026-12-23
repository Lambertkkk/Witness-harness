/**
 * Model catalog + live discovery (ADR 0022).
 *
 * A provider key unlocks ALL models on that endpoint — not just one default.
 * `cfg.model` is passed verbatim to the wire, so an unknown/new model id must
 * still be selectable. This module is the single source of truth for:
 *   - built-in known models (labels + capabilities),
 *   - resolving a user's `/model <id>` to (provider, model),
 *   - querying the endpoint's OpenAI-compatible `GET /models`.
 */
import type { Provider } from "./types.js";

export type ModelInfo = {
  id: string;
  label: string;
  /** Shown next to the id so the user knows which key / endpoint it uses. */
  provider: Provider;
  /** Only true for ids we ship; dynamically discovered ids are marked too. */
  builtin: boolean;
  /** Image input supported (official vision guide). */
  vision?: boolean;
  /** Trained for computer-use grounding (1214+; older builds are not
   *  recommended for CU per the official guide). */
  computerUse?: boolean;
};

/** Built-in catalog. IDs are the OFFICIAL API ids (ADR 0002 / D6). */
const CATALOG: Record<
  Provider,
  { id: string; label: string; vision?: boolean; computerUse?: boolean }[]
> = {
  deepseek: [
    // Wire id stays deepseek-flash (the API accepts only that name);
    // deepseek-v4.1-flash is the display name users recognize. The
    // backend behind this id is V4.1-Flash-1214 ("API calls remain
    // unchanged"): officially vision-capable and computer-use trained.
    { id: "deepseek-flash", label: "deepseek-v4.1-flash · 默认 / 多模态", vision: true, computerUse: true },
    { id: "deepseek-v4-pro", label: "V4-Pro · 仅文本 / 更强推理", vision: false, computerUse: false },
    { id: "deepseek-chat", label: "V3.2 非思考模式（兼容名）", vision: false, computerUse: false },
    { id: "deepseek-reasoner", label: "V3.2 思考模式（兼容名）", vision: false, computerUse: false },
  ],
  longcat: [{ id: "LongCat-2.5", label: "LongCat 2.5 · 默认" }],
  "opencode-go": [
    { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash 1214 · 默认 / 多模态", vision: true, computerUse: true },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro · 更强推理" },
    { id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", vision: true },
    { id: "kimi-k3", label: "Kimi K3", vision: true },
    { id: "glm-5.4", label: "GLM-5.4", vision: true },
    { id: "glm-5.3-flash", label: "GLM-5.3-Flash", vision: true },
    { id: "qwen3.8-max", label: "Qwen3.8 Max", vision: true },
    { id: "minimax-m4", label: "MiniMax M4", vision: true },
    { id: "longcat-2.5", label: "LongCat 2.5", vision: true },
    { id: "step-5", label: "Step 5", vision: true },
    { id: "mimo-v2.6-pro", label: "MiMo-V2.6-Pro", vision: true },
  ],
  openai: [
    { id: "gpt-5-mini", label: "GPT-5 Mini · 默认" },
    { id: "gpt-5", label: "GPT-5" },
    { id: "gpt-4.1", label: "GPT-4.1" },
    { id: "gpt-4.1-mini", label: "GPT-4.1 Mini" },
  ],
  openrouter: [
    { id: "anthropic/claude-sonnet-4.5", label: "Claude Sonnet 4.5" },
    { id: "google/gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "openai/gpt-5-mini", label: "GPT-5 Mini (OpenRouter)" },
    { id: "deepseek/deepseek-chat-v3.1", label: "DeepSeek Chat V3.1 (OpenRouter)" },
  ],
  siliconflow: [
    { id: "Qwen/Qwen2.5-Coder-32B-Instruct", label: "Qwen2.5 Coder 32B · 默认" },
    { id: "Qwen/Qwen3-Coder-480B-A22B-Instruct", label: "Qwen3 Coder 480B" },
    { id: "deepseek-ai/DeepSeek-V3", label: "DeepSeek V3" },
  ],
  ollama: [
    { id: "qwen2.5-coder:14b", label: "Qwen2.5 Coder 14B (本地) · 默认" },
    { id: "qwen3-coder:30b", label: "Qwen3 Coder 30B (本地)" },
    { id: "deepseek-r1:14b", label: "DeepSeek R1 14B (本地)" },
  ],
};

/** Provider alias -> canonical provider key. */
const PROVIDER_ALIASES: Record<string, Provider> = {
  deepseek: "deepseek",
  ds: "deepseek",
  longcat: "longcat",
  long: "longcat",
  lc: "longcat",
  龙猫: "longcat",
  "opencode-go": "opencode-go",
  opencode: "opencode-go",
  oc: "opencode-go",
  ocg: "opencode-go",
  go: "opencode-go",
};

/** Resolve a provider alias token (`go`, `ds`, `龙猫`, …) to its canonical id. */
export function providerAlias(token: string): Provider | undefined {
  return PROVIDER_ALIASES[token.trim().toLowerCase()];
}

/** Case-insensitive aliases that let the user type a friendly name. */
const MODEL_ALIASES: Record<string, string> = {
  flash: "deepseek-flash",
  "v4.1": "deepseek-flash",
  "v4.1flash": "deepseek-flash",
  "v4.1-flash": "deepseek-flash",
  "v4-flash": "deepseek-flash",
  // Display name users pick (deepseek-v4.1-flash) → wire id. The DeepSeek
  // API rejects the display name with a 400 (verified live).
  "deepseek-v4.1-flash": "deepseek-flash",
  v4pro: "deepseek-v4-pro",
  "v4-pro": "deepseek-v4-pro",
  pro: "deepseek-v4-pro",
  chat: "deepseek-chat",
  reasoner: "deepseek-reasoner",
};

/** All built-in models, DeepSeek first for a stable display order. */
export function builtinModels(): ModelInfo[] {
  const out: ModelInfo[] = [];
  for (const provider of [
    "deepseek",
    "longcat",
    "opencode-go",
    "openai",
    "openrouter",
    "siliconflow",
    "ollama",
  ] as Provider[]) {
    for (const m of CATALOG[provider])
      out.push({ ...m, provider, builtin: true });
  }
  return out;
}

export function modelsFor(provider: Provider): ModelInfo[] {
  return CATALOG[provider].map((m) => ({
    ...m,
    provider,
    builtin: true,
  }));
}

export function defaultModelFor(provider: Provider): string {
  return CATALOG[provider][0]!.id;
}

/**
 * Capability lookup for a (provider, model) pair. Catalog flags win;
 * any id carrying the 1214 build tag qualifies for vision + computer
 * use on whichever gateway serves it (official guide: "1214 and
 * later"). Unknown/plugin ids return {} — callers treat missing
 * flags permissively (pass-through / register) rather than blocking.
 */
export function modelCaps(
  provider: string,
  modelId: string,
): { vision?: boolean; computerUse?: boolean } {
  const id = normalizeModelId(modelId);
  const rows = (CATALOG as Record<string, { id: string; vision?: boolean; computerUse?: boolean }[]>)[
    provider
  ];
  const hit = rows?.find((m) => m.id === id);
  if (hit) return { vision: hit.vision, computerUse: hit.computerUse };
  if (id.toLowerCase().includes("1214")) return { vision: true, computerUse: true };
  return {};
}

/** Computer-use tools are offered unless the model is a known
 *  non-CU build (officially: pre-1214 DeepSeek builds). Unknown and
 *  plugin/custom models stay permissive — the user chose them. */
export function supportsComputerUse(provider: string, modelId: string): boolean {
  return modelCaps(provider, modelId).computerUse !== false;
}

/** Normalize a user-typed token to a canonical model id (or leave it verbatim). */
export function normalizeModelId(raw: string): string {
  const k = raw.trim().toLowerCase();
  return MODEL_ALIASES[k] ?? raw.trim();
}

/**
 * Infer the provider from a model id. DeepSeek-style ids and the friendly
 * aliases go to DeepSeek; LongCat ids go to LongCat. Unknown ids stay with the
 * current provider (forward-compatible: a brand-new model on either endpoint
 * is still usable without a code change).
 */
export function inferProvider(modelId: string, current: Provider): Provider {
  const k = modelId.trim().toLowerCase();
  if (PROVIDER_ALIASES[k]) return PROVIDER_ALIASES[k];
  // OpenCode Go catalog ids overlap DeepSeek / LongCat names — while on Go,
  // a known Go model stays on Go instead of switching to the native preset.
  if (
    current === "opencode-go" &&
    CATALOG["opencode-go"].some((m) => m.id.toLowerCase() === k)
  )
    return "opencode-go";
  if (k.startsWith("longcat")) return "longcat";
  // Ollama tags carry a ":size" suffix (qwen2.5-coder:14b); nothing else does.
  if (k.includes(":")) return "ollama";
  // SiliconFlow ids are namespaced by vendor (Qwen/…, deepseek-ai/…).
  if (k.startsWith("qwen/") || k.startsWith("deepseek-ai/")) return "siliconflow";
  // OpenRouter slugs are vendor-prefixed; check after SiliconFlow.
  if (k.startsWith("anthropic/") || k.startsWith("google/")) return "openrouter";
  if (/^(gpt-|o[134]-|chatgpt-)/.test(k)) return "openai";
  if (
    k.startsWith("deepseek") ||
    k in MODEL_ALIASES ||
    k === "flash" ||
    k === "pro" ||
    k === "chat" ||
    k === "reasoner"
  )
    return "deepseek";
  return current;
}

/** Resolve `/model <token>` into (provider, canonical model id). */
export function resolveModel(
  raw: string,
  current: Provider,
): { provider: Provider; model: string } {
  const token = raw.trim();
  const alias = PROVIDER_ALIASES[token.toLowerCase()];
  if (alias) return { provider: alias, model: defaultModelFor(alias) };
  // Friendly aliases resolve within the current OpenCode Go catalog first
  // (Go's wire ids are deepseek-v4.1-flash / deepseek-v4-pro, unlike the
  // native DeepSeek preset's deepseek-flash alias).
  if (current === "opencode-go") {
    const k = token.toLowerCase();
    if (["flash", "v4.1", "v4.1flash", "v4.1-flash", "deepseek-v4.1-flash"].includes(k))
      return { provider: "opencode-go", model: "deepseek-v4.1-flash" };
    if (["pro", "v4pro", "v4-pro", "deepseek-v4-pro"].includes(k))
      return { provider: "opencode-go", model: "deepseek-v4-pro" };
  }
  const model = normalizeModelId(token);
  return { provider: inferProvider(model, current), model };
}

/** Safety: model ids are sent verbatim to the wire, so reject control chars. */
export function validModelId(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= 128 &&
    !/[\x00-\x1f\x7f\s]/.test(id) &&
    !/[<>`"']/.test(id)
  );
}

/**
 * Query the endpoint's OpenAI-compatible `GET /models` using the SAME api key.
 * Returns `[]` on ANY failure (offline, 404, auth, bad JSON) — discovery is a
 * nicety, never a blocker. Unknown ids are still usable via `/model <id>`.
 */
export async function fetchModels(
  baseURL: string,
  apiKey: string,
  timeoutMs = 4000,
): Promise<string[]> {
  if (!apiKey) return [];
  try {
    const url = `${baseURL.replace(/\/+$/, "")}/models`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as {
      data?: { id?: unknown }[];
      models?: { id?: unknown }[];
    };
    const rows = body.data ?? body.models ?? [];
    return [
      ...new Set(
        rows
          .map((r) => (typeof r?.id === "string" ? r.id.trim() : ""))
          .filter((id) => validModelId(id)),
      ),
    ].sort();
  } catch {
    return [];
  }
}
