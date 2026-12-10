import { useEffect, useState } from "react";
import { useHarness } from "../state/store";
import type { ProviderPreset } from "./models";
import { cachePluginProviders, readCachedPluginProviders } from "./customModels";
import type { PluginProviderInfo } from "../types/harness";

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
  const [presets, setPresets] = useState<ProviderPreset[]>(() =>
    readCachedPluginProviders(),
  );
  useEffect(() => {
    let alive = true;
    adapter
      .listPlugins?.()
      .then((plugins) => {
        if (!alive) return;
        const next = plugins.flatMap((pl) => (pl.provider ? [pluginProviderToPreset(pl.provider)] : []));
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
