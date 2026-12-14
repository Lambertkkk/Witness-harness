import { useEffect, useState } from "react";
import { PROVIDERS_FRONTEND, type ModelOption, type ProviderPreset } from "./models";

/**
 * User-maintained custom models, persisted per provider in localStorage.
 * Preset catalogs stay the floor; the user's own additions merge on top
 * (deduped by id) wherever model lists render. This is the user's list —
 * presets are never mutated by these helpers.
 */

const KEY = "witness:custom-models:v1";
export const CUSTOM_MODELS_CHANGED_EVENT = "witness:custom-models-changed";

/** providerId -> ordered custom model ids. */
export type CustomModels = Record<string, string[]>;

export function readCustomModels(): CustomModels {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const out: CustomModels = {};
    for (const [provider, ids] of Object.entries(raw)) {
      if (Array.isArray(ids)) {
        out[provider] = ids.filter((i): i is string => typeof i === "string" && i.trim().length > 0);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeCustomModels(models: CustomModels): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(models));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CUSTOM_MODELS_CHANGED_EVENT));
  return true;
}

/** Add a model id to a provider's custom list. Returns true when added. */
export function addCustomModel(providerId: string, modelId: string): boolean {
  const id = modelId.trim();
  if (!providerId || !id) return false;
  const all = readCustomModels();
  const list = all[providerId] ?? [];
  if (list.includes(id)) return false;
  all[providerId] = [...list, id];
  return writeCustomModels(all);
}

export function removeCustomModel(providerId: string, modelId: string): void {
  const all = readCustomModels();
  const list = (all[providerId] ?? []).filter((i) => i !== modelId);
  if (list.length) all[providerId] = list;
  else delete all[providerId];
  writeCustomModels(all);
}

/** Preset models for a provider plus user customs appended (deduped). */
export function mergeProviderModels(preset: ProviderPreset, customs: CustomModels): ModelOption[] {
  const presetIds = new Set(preset.models.map((m) => m.id));
  const extra = (customs[preset.id] ?? [])
    .filter((id) => !presetIds.has(id))
    .map((id) => ({ id, label: id, hint: "自定义", provider: preset.id }));
  return [...preset.models, ...extra];
}

/**
 * Single source of truth for model/provider self-healing, shared by
 * the store (boot state) and the transport (every send) so the UI
 * selection and the wire selection can never drift apart:
 * - plugin provider whose live roster lists the model verbatim
 *   (raw id) or by its normalized wire id → keep the pair as-is;
 * - plugin provider NOT listing it, but a builtin provider owning
 *   the normalized id → redirect to that builtin (wire id);
 * - builtin provider mismatch → redirect only when the model is not
 *   a user custom registered under the current provider.
 */
export function effectiveSelection(
  modelId: string | undefined,
  providerId: string | undefined,
): { modelId?: string; providerId?: string } {
  if (!modelId || !providerId) return { modelId, providerId };
  const norm = modelId === "deepseek-v4.1-flash" ? "deepseek-flash" : modelId;
  const plugin = readCachedPluginProviders().find((p) => p.id === providerId);
  if (plugin) {
    if (plugin.models.some((m) => m.id === modelId || m.id === norm)) {
      return { modelId, providerId };
    }
    // A user custom registered under the plugin provider is verbatim
    // by definition — never redirect it away.
    if ((readCustomModels()[providerId] ?? []).includes(modelId)) {
      return { modelId, providerId };
    }
    // The cached roster may be stale/partial (previous session's
    // fetch, or this session's discovery hasn't landed yet): only
    // redirect once a fetch this session has verified the roster.
    if (!pluginCacheVerified) return { modelId, providerId };
    const owner = PROVIDERS_FRONTEND.find((p) =>
      p.models.some((m) => m.id === norm),
    );
    return owner ? { modelId: norm, providerId: owner.id } : { modelId, providerId };
  }
  // Unknown non-builtin provider with no cached roster yet (cold
  // start: plugin list hasn't landed): never guess-redirect — the
  // model may well be listed verbatim once discovery completes.
  const knownBuiltin =
    providerId === "custom" ||
    PROVIDERS_FRONTEND.some((p) => p.id === providerId);
  if (!knownBuiltin) return { modelId, providerId };
  const owner = PROVIDERS_FRONTEND.find((p) =>
    p.models.some((m) => m.id === norm),
  );
  const isUserCustom = (readCustomModels()[providerId] ?? []).includes(modelId);
  if (
    owner &&
    owner.id !== providerId &&
    !isUserCustom
  ) {
    return { modelId: norm, providerId: owner.id };
  }
  // Same-provider normalization: deepseek-v4.1-flash saved under the
  // deepseek provider must still go out as the wire id
  // deepseek-flash (the API rejects the display id).
  if (owner && owner.id === providerId && norm !== modelId && !isUserCustom) {
    return { modelId: norm, providerId };
  }
  return { modelId, providerId };
}

/* ---- plugin provider cache (shared with the transport layer) ---- */

const PLUGIN_CACHE_KEY = "witness:plugin-providers:v1";

/** Last fetched plugin provider presets (for sync lookups like the above). */
export function readCachedPluginProviders(): ProviderPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PLUGIN_CACHE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (p): p is ProviderPreset =>
        typeof p === "object" &&
        p !== null &&
        typeof (p as ProviderPreset).id === "string" &&
        Array.isArray((p as ProviderPreset).models),
    );
  } catch {
    return [];
  }
}

/** Set when cachePluginProviders runs this session (a completed
 *  discovery fetch). Until then the localStorage roster is
 *  unverified and must not drive redirects (see effectiveSelection). */
let pluginCacheVerified = false;

export function cachePluginProviders(presets: ProviderPreset[]): void {
  pluginCacheVerified = true;
  try {
    localStorage.setItem(PLUGIN_CACHE_KEY, JSON.stringify(presets));
  } catch {
    /* storage unavailable */
  }
}

/** Live subscription to the custom-model store (same-tab event + cross-tab storage). */
export function useCustomModels(): CustomModels {
  const [models, setModels] = useState<CustomModels>(() => readCustomModels());
  useEffect(() => {
    const refresh = () => setModels(readCustomModels());
    window.addEventListener(CUSTOM_MODELS_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CUSTOM_MODELS_CHANGED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return models;
}
