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

function writeCustomModels(models: CustomModels): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(models));
  } catch {
    /* storage unavailable — list still works in-memory for this session */
  }
  window.dispatchEvent(new Event(CUSTOM_MODELS_CHANGED_EVENT));
}

/** Add a model id to a provider's custom list. Returns true when added. */
export function addCustomModel(providerId: string, modelId: string): boolean {
  const id = modelId.trim();
  if (!providerId || !id) return false;
  const all = readCustomModels();
  const list = all[providerId] ?? [];
  if (list.includes(id)) return false;
  all[providerId] = [...list, id];
  writeCustomModels(all);
  return true;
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
    const owner = PROVIDERS_FRONTEND.find((p) =>
      p.models.some((m) => m.id === norm),
    );
    return owner ? { modelId: norm, providerId: owner.id } : { modelId, providerId };
  }
  const owner = PROVIDERS_FRONTEND.find((p) =>
    p.models.some((m) => m.id === norm),
  );
  if (
    owner &&
    owner.id !== providerId &&
    !(readCustomModels()[providerId] ?? []).includes(modelId)
  ) {
    return { modelId: norm, providerId: owner.id };
  }
  return { modelId, providerId };
}

/** Provider id owning a model (preset, custom, or plugin), if known. */
export function providerOfModel(modelId: string): string | undefined {
  const preset = PROVIDERS_FRONTEND.find((p) => p.models.some((m) => m.id === modelId));
  if (preset) return preset.id;
  const customs = readCustomModels();
  const customOwner = Object.entries(customs).find(([, ids]) =>
    ids.includes(modelId),
  )?.[0];
  if (customOwner) return customOwner;
  return readCachedPluginProviders().find((p) =>
    p.models.some((m) => m.id === modelId),
  )?.id;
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

export function cachePluginProviders(presets: ProviderPreset[]): void {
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
