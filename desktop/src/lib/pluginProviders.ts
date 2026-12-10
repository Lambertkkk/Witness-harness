import { useEffect, useState } from "react";
import { useHarness } from "../state/store";
import type { ProviderPreset } from "./models";
import { cachePluginProviders, readCachedPluginProviders } from "./customModels";
import type { PluginProviderInfo } from "../types/harness";

const DISABLED_KEY = "witness:disabled-plugins";

/** Local mirror of the server-side disabled-plugin set (instant filter
 *  for cached presets before the server list refreshes). */
export function readDisabledPluginNames(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(DISABLED_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return new Set();
    return new Set(
      raw
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

export function writeDisabledPluginNames(names: Iterable<string>): void {
  try {
    localStorage.setItem(DISABLED_KEY, JSON.stringify([...names]));
  } catch {
    /* storage unavailable */
  }
}

/** Convert a server-validated plugin provider into a frontend preset. */
export function pluginProviderToPreset(p: PluginProviderInfo): ProviderPreset {
  return {
    id: p.id,
    label: p.label,
    baseURL: p.baseURL,
    keyEnv: p.keyEnv,
    keyHint: p.keyHint,
    keyUrl: p.keyUrl,
    models: p.models.map((m) => ({
      id: m.id,
      label: m.label || m.id,
      hint: m.hint,
      provider: p.id,
      ...(typeof m.supportsImages === "boolean" ? { supportsImages: m.supportsImages } : {}),
    })),
    ...(p.authAvailable ? { authAvailable: true } : {}),
  };
}

/**
 * Live list of plugin-registered providers (from witness/plugins/list),
 * merged after the builtin presets wherever provider lists render.
 * Last fetched list is cached so sync lookups (transport baseURL fallback)
 * work before the fetch lands.
 */
export function usePluginProviders(): ProviderPreset[] {
  const { adapter } = useHarness();
  const [presets, setPresets] = useState<ProviderPreset[]>(() => {
    const disabled = readDisabledPluginNames();
    return readCachedPluginProviders().filter((p) => !disabled.has(p.id.toLowerCase()));
  });
  useEffect(() => {
    let alive = true;
    adapter
      .listPlugins?.()
      .then((plugins) => {
        if (!alive) return;
        const disabled = readDisabledPluginNames();
        const next = plugins.flatMap((pl) =>
          pl.provider && pl.enabled !== false && !disabled.has(pl.name.toLowerCase())
            ? [pluginProviderToPreset(pl.provider)]
            : [],
        );
        cachePluginProviders(next);
        setPresets(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [adapter]);
  return presets;
}
