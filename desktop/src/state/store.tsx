import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { EMPTY_STATE, type AppState, type HarnessEvent } from "../types/harness";
import { reducer, settleStreaming, type Action } from "./reducer";
import type { HarnessAdapter } from "../adapters/types";
import { MockAdapter } from "../adapters/mock/MockAdapter";
import { RealAdapter } from "../adapters/real/RealAdapter";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_PERMISSION_ID,
  DEFAULT_PROVIDER_ID,
  DEFAULT_REASONING_ID,
} from "../lib/models";

interface HarnessContextValue {
  state: AppState;
  dispatch: (a: Action) => void;
  adapter: HarnessAdapter;
  setAdapterKind: (kind: "mock" | "real") => void;
  /** Demo-only helpers exposed so the shell can trigger scripted states. */
  mock: MockAdapter | null;
}

const HarnessContext = createContext<HarnessContextValue | null>(null);

const PREFS_KEY = "witness:prefs";

interface Prefs {
  theme: AppState["theme"];
  density: AppState["density"];
  uiFont: string;
  codeFont: string;
  adapter: "mock" | "real";
  modelId: string;
  permissionId: string;
  providerId: string;
  reasoningId: string;
  providerBaseURL: string;
}

function readPrefs(): Partial<Prefs> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
  } catch {
    return {};
  }
}

function writePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* storage may be unavailable */
  }
}

function initialPrefs(): Prefs {
  const saved = readPrefs();
  const envDefault =
    (import.meta.env.VITE_HARNESS_ADAPTER as "mock" | "real" | undefined) ?? "mock";
  return {
    theme: saved.theme ?? "dark",
    density: saved.density ?? "comfortable",
    uiFont: saved.uiFont ?? "Inter",
    codeFont: saved.codeFont ?? "JetBrains Mono",
    adapter: saved.adapter ?? envDefault,
    modelId: saved.modelId ?? DEFAULT_MODEL_ID,
    permissionId: saved.permissionId ?? DEFAULT_PERMISSION_ID,
    providerId: saved.providerId ?? DEFAULT_PROVIDER_ID,
    reasoningId: saved.reasoningId ?? DEFAULT_REASONING_ID,
    providerBaseURL: saved.providerBaseURL ?? "",
  };
}

export function HarnessProvider({ children }: { children: ReactNode }) {
  const prefs = useRef(initialPrefs());
  const [state, dispatch] = useReducer(reducer, {
    ...EMPTY_STATE,
    theme: prefs.current.theme,
    density: prefs.current.density,
    uiFont: prefs.current.uiFont,
    codeFont: prefs.current.codeFont,
    adapter: prefs.current.adapter,
    modelId: prefs.current.modelId,
    permissionId: prefs.current.permissionId,
    providerId: prefs.current.providerId,
    reasoningId: prefs.current.reasoningId,
    providerBaseURL: prefs.current.providerBaseURL,
  });

  const adapterRef = useRef<HarnessAdapter | null>(null);
  const emitRef = useRef<(e: HarnessEvent) => void>(() => {});

  // The emit callback is stable so adapters never capture a stale dispatch.
  emitRef.current = (e: HarnessEvent) => {
    dispatch(e);
    if (e.type === "status_change" && (e.status === "idle" || e.status === "completed")) {
      dispatch({ type: "ui/settle_streaming" });
    }
  };

  const buildAdapter = useCallback((kind: "mock" | "real"): HarnessAdapter => {
    return kind === "real" ? new RealAdapter() : new MockAdapter();
  }, []);

  // Boot + restart when the adapter kind changes. Reads state.adapter (not the
  // boot-time pref) so a runtime switch really rebuilds the transport.
  useEffect(() => {
    const adapter = buildAdapter(state.adapter);
    adapterRef.current = adapter;
    adapter.start((e) => emitRef.current(e));
    dispatch({ type: "ui/set_connection", connection: "open" });
    return () => {
      adapter.stop();
      adapterRef.current = null;
    };
  }, [buildAdapter, state.adapter]);

  // Persist prefs and reflect them on <html>.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = state.theme;
    root.dataset.density = state.density;
    root.style.setProperty(
      "--ui-font-family",
      state.uiFont === "Inter"
        ? "var(--font-ui)"
        : state.uiFont === "系统默认"
          ? `system-ui, "Microsoft YaHei", "PingFang SC", sans-serif`
          : `"${state.uiFont}", var(--font-ui)`,
    );
    root.style.setProperty(
      "--code-font-family",
      state.codeFont === "JetBrains Mono"
        ? "var(--font-code)"
        : `"${state.codeFont}", var(--font-code)`,
    );
    writePrefs({
      theme: state.theme,
      density: state.density,
      uiFont: state.uiFont,
      codeFont: state.codeFont,
      adapter: state.adapter,
      modelId: state.modelId,
      permissionId: state.permissionId,
      providerId: state.providerId,
      reasoningId: state.reasoningId,
      providerBaseURL: state.providerBaseURL,
    });
  }, [
    state.theme,
    state.density,
    state.uiFont,
    state.codeFont,
    state.adapter,
    state.modelId,
    state.permissionId,
    state.providerId,
    state.reasoningId,
    state.providerBaseURL,
  ]);

  const setAdapterKind = useCallback((kind: "mock" | "real") => {
    dispatch({ type: "ui/set_adapter", adapter: kind });
  }, []);

  const value = useMemo<HarnessContextValue>(
    () => ({
      state,
      dispatch,
      adapter:
        adapterRef.current ??
        ({ kind: "mock", start() {}, stop() {} } as unknown as HarnessAdapter),
      setAdapterKind,
      mock: adapterRef.current instanceof MockAdapter ? adapterRef.current : null,
    }),
    [state, setAdapterKind],
  );

  return <HarnessContext.Provider value={value}>{children}</HarnessContext.Provider>;
}

export function useHarness(): HarnessContextValue {
  const ctx = useContext(HarnessContext);
  if (!ctx) throw new Error("useHarness must be used inside <HarnessProvider>");
  return ctx;
}

export { settleStreaming };
