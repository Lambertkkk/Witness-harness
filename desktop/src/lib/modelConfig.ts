import { useEffect, useState } from "react";
import { getApiKey, PROVIDERS_FRONTEND } from "./models";

/**
 * Which providers the user has actually configured. A provider counts as
 * configured when the user applied it in Settings (recorded here) or has a
 * stored API key for it. Unconfigured providers' models are not offered in
 * pickers — no fake selectable models before setup.
 */

const KEY = "witness:configured-providers";
export const CONFIGURED_PROVIDERS_CHANGED_EVENT = "witness:configured-providers-changed";
/** App-level event: open the settings dialog (ModelPicker empty state). */
export const OPEN_SETTINGS_EVENT = "witness:open-settings";

export function readAppliedProviders(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((i): i is string => typeof i === "string") : [];
  } catch {
    return [];
  }
}

export function markProviderConfigured(providerId: string): void {
  if (!providerId) return;
  const applied = readAppliedProviders();
  if (!applied.includes(providerId)) {
    try {
      localStorage.setItem(KEY, JSON.stringify([...applied, providerId]));
    } catch {
      /* storage unavailable */
    }
  }
  window.dispatchEvent(new Event(CONFIGURED_PROVIDERS_CHANGED_EVENT));
}

/** Providers considered configured: applied in Settings or holding a key. */
export function configuredProviderIds(applied: string[] = readAppliedProviders()): Set<string> {
  const out = new Set(applied);
  for (const p of PROVIDERS_FRONTEND) {
    if (getApiKey(p.id)) out.add(p.id);
  }
  return out;
}

export function isProviderConfigured(providerId: string, applied?: string[]): boolean {
  return configuredProviderIds(applied).has(providerId);
}

/** Live subscription to the applied-providers record. */
export function useConfiguredProviders(): Set<string> {
  const [applied, setApplied] = useState<string[]>(() => readAppliedProviders());
  const [apiEpoch, setApiEpoch] = useState(0);
  useEffect(() => {
    const refresh = () => {
      setApplied(readAppliedProviders());
      setApiEpoch((n) => n + 1);
    };
    window.addEventListener(CONFIGURED_PROVIDERS_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CONFIGURED_PROVIDERS_CHANGED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  // apiEpoch re-runs the derivation when keys change elsewhere (setApiKey in
  // Settings dispatches the same event via markProviderConfigured).
  void apiEpoch;
  return configuredProviderIds(applied);
}
