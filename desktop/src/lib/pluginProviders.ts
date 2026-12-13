import { useEffect, useRef, useState } from "react";
import { useHarnessActions } from "../state/store";
import type { ProviderPreset } from "./models";
import { cachePluginProviders, readCachedPluginProviders } from "./customModels";
import type { PluginProviderInfo } from "../types/harness";

const DISABLED_KEY = "witness:disabled-plugins";

/** Fired by the plugins panel after a toggle so long-lived provider
 *  consumers (model picker) refetch instead of showing stale models. */
export const PLUGINS_CHANGED_EVENT = "witness:plugins-changed";

export function notifyPluginsChanged(): void {
  window.dispatchEvent(new Event(PLUGINS_CHANGED_EVENT));
}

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
  const { adapter } = useHarnessActions();
  const [presets, setPresets] = useState<ProviderPreset[]>(() => {
    const disabled = readDisabledPluginNames();
    return readCachedPluginProviders().filter((p) => !disabled.has(p.id.toLowerCase()));
  });
  const healScheduledRef = useRef(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const onChanged = () => setNonce((n) => n + 1);
    window.addEventListener(PLUGINS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(PLUGINS_CHANGED_EVENT, onChanged);
  }, []);
  useEffect(() => {
    let alive = true;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async (): Promise<void> => {
      try {
        const plugins = (await adapter.listPlugins?.()) ?? [];
        if (!alive) return;
        // An empty result — or a list with no provider-bearing plugin
        // at all — almost always means the request raced server
        // initialization or a discovery hiccup, NOT "providers gone".
        // Never overwrite a good cache with it; retry with backoff
        // (up to ~30s) until providers show up. A trustworthy empty
        // (every provider disabled) still carries provider entries
        // with enabled=false, so it lands immediately below.
        const hasProvider = plugins.some((pl) => pl.provider);
        const cachedCount = readCachedPluginProviders().length;
        if (!hasProvider && (cachedCount > 0 || retries < 8)) {
          if (retries < 8) {
            const delays = [1000, 2000, 3000, 5000, 8000, 13000, 21000, 30000];
            timer = setTimeout(() => void attempt(), delays[retries] ?? 30000);
            retries += 1;
          }
          return;
        }
        retries = 0;
        const disabled = readDisabledPluginNames();
        const next = plugins.flatMap((pl) =>
          pl.provider && pl.enabled !== false && !disabled.has(pl.name.toLowerCase())
            ? [pluginProviderToPreset(pl.provider)]
            : [],
        );
        cachePluginProviders(next);
        setPresets(next);
        // One self-heal refetch: a cold-start discovery failure lands
        // the tiny manifest fallback roster here (accepted above
        // because it HAS providers); 20s later the gateway usually
        // answers and the full discovered catalog replaces it.
        if (!healScheduledRef.current) {
          healScheduledRef.current = true;
          timer = setTimeout(() => void attempt(), 20000);
        }
      } catch {
        if (alive && retries < 8) {
          const delays = [1000, 2000, 3000, 5000, 8000, 13000, 21000, 30000];
          timer = setTimeout(() => void attempt(), delays[retries] ?? 30000);
          retries += 1;
        }
      }
    };
    void attempt();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [adapter, nonce]);
  return presets;
}
