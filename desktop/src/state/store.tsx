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
import { RealAdapter } from "../adapters/real/RealAdapter";
import {
  DEFAULT_MODE_ID,
  DEFAULT_MODEL_ID,
  DEFAULT_PERMISSION_ID,
  DEFAULT_PROVIDER_ID,
  DEFAULT_REASONING_ID,
} from "../lib/models";
import { effectiveSelection } from "../lib/customModels";

interface HarnessContextValue {
  state: AppState;
  dispatch: (a: Action) => void;
  adapter: HarnessAdapter;
}

const HarnessContext = createContext<HarnessContextValue | null>(null);

/**
 * Stable half of the store (dispatch + adapter never change identity).
 * Components that only act — approval cards, panels that call the
 * adapter, settings sub-pages — subscribe here instead of the combined
 * context, so a streaming token no longer re-renders them. This is the
 * first step of splitting the single-context store (H4); components
 * that read `state` still re-render on state changes via useHarness().
 */
interface HarnessStableValue {
  dispatch: (a: Action) => void;
  adapter: HarnessAdapter;
}

const HarnessStableContext = createContext<HarnessStableValue | null>(null);

const PREFS_KEY = "witness:prefs";
const PINNED_KEY = "witness:pinned-sessions";

/** Persisted pinned session ids (pins survive restarts; the server
 *  session list itself carries no pin state). */
function readPinnedIds(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(PINNED_KEY) ?? "[]") as unknown;
    return new Set(
      Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [],
    );
  } catch {
    return new Set();
  }
}

interface Prefs {
  theme: AppState["theme"];
  density: AppState["density"];
  proseSize: AppState["proseSize"];
  uiFont: string;
  codeFont: string;
  modelId: string;
  permissionId: string;
  providerId: string;
  reasoningId: string;
  modeId: string;
  defaultModelId: string;
  defaultProviderId: string;
  providerBaseURL: string;
  providerBaseURLOwner: string;
  sandboxMode: AppState["sandboxMode"];
  browserAutoOpen: boolean;
  screenshotHotkey: boolean;
}

const KNOWN_THEMES = [
  "dark",
  "light",
  "paper",
  "swiss",
  "graphite",
  "industry",
  "grid",
  "codex",
] as const;

function readPrefs(): Partial<Prefs> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as unknown;
    // A stored "null" (or any non-object) used to crash boot with a
    // TypeError on every launch until the user cleared site data.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const prefs = parsed as Partial<Prefs>;
    if (
      prefs.theme !== undefined &&
      !(KNOWN_THEMES as readonly string[]).includes(prefs.theme)
    ) {
      prefs.theme = "light";
    }
    if (
      prefs.density !== undefined &&
      prefs.density !== "comfortable" &&
      prefs.density !== "compact"
    ) {
      prefs.density = "comfortable";
    }
    return prefs;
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
  // Shared self-heal (same rule the transport applies per send, so
  // UI selection and wire selection cannot drift): redirect only
  // when the saved provider's roster lacks the model in both raw and
  // normalized form and a builtin provider owns it.
  const eff = effectiveSelection(
    saved.modelId,
    saved.providerId ?? DEFAULT_PROVIDER_ID,
  );
  const effProviderId = eff.providerId ?? DEFAULT_PROVIDER_ID;
  // Display→wire migration applies only on the direct-DeepSeek path;
  // a plugin roster listing the raw id keeps it verbatim.
  const migratedModelId =
    eff.modelId === "deepseek-v4.1-flash" && effProviderId === "deepseek"
      ? DEFAULT_MODEL_ID
      : (eff.modelId ?? DEFAULT_MODEL_ID);
  return {
    theme: saved.theme ?? "light",
    density: saved.density ?? "comfortable",
    proseSize:
      saved.proseSize === "sm" || saved.proseSize === "lg" ? saved.proseSize : "md",
    uiFont: saved.uiFont ?? "Inter",
    codeFont: saved.codeFont ?? "JetBrains Mono",
    // Migrate the display-name id stored by the brief rename experiment
    // back to the wire id (label shows deepseek-v4.1-flash regardless).
    modelId: migratedModelId,
    permissionId: saved.permissionId ?? DEFAULT_PERMISSION_ID,
    providerId: effProviderId,
    reasoningId: saved.reasoningId ?? DEFAULT_REASONING_ID,
    modeId: saved.modeId === "expert" ? "expert" : DEFAULT_MODE_ID,
    defaultModelId:
      typeof saved.defaultModelId === "string" && saved.defaultModelId
        ? saved.defaultModelId
        : typeof saved.modelId === "string" && saved.modelId
          ? saved.modelId
          : DEFAULT_MODEL_ID,
    defaultProviderId:
      typeof saved.defaultProviderId === "string" && saved.defaultProviderId
        ? saved.defaultProviderId
        : typeof saved.providerId === "string" && saved.providerId
          ? saved.providerId
          : DEFAULT_PROVIDER_ID,
    providerBaseURL: saved.providerBaseURL ?? "",
    providerBaseURLOwner:
      typeof saved.providerBaseURLOwner === "string" ? saved.providerBaseURLOwner : "",
    // No saved tier yet: Full Access users start with the sandbox off
    // (their permission already means unrestricted); everyone else
    // starts at the trusted-read default.
    sandboxMode:
      saved.sandboxMode === "workspace" ||
      saved.sandboxMode === "trusted" ||
      saved.sandboxMode === "off"
        ? saved.sandboxMode
        : saved.permissionId === "full"
          ? "off"
          : "trusted",
    browserAutoOpen: saved.browserAutoOpen === true,
    screenshotHotkey: saved.screenshotHotkey !== false,
  };
}

export function HarnessProvider({ children }: { children: ReactNode }) {
  // Lazy: useRef(initialPrefs()) would re-read+parse localStorage on
  // every render (argument evaluated eagerly).
  const prefs = useRef<Prefs | null>(null);
  if (prefs.current === null) prefs.current = initialPrefs();
  const [state, dispatch] = useReducer(reducer, {
    ...EMPTY_STATE,
    theme: prefs.current.theme,
    density: prefs.current.density,
    proseSize: prefs.current.proseSize,
    uiFont: prefs.current.uiFont,
    codeFont: prefs.current.codeFont,
    modelId: prefs.current.modelId,
    permissionId: prefs.current.permissionId,
    providerId: prefs.current.providerId,
    reasoningId: prefs.current.reasoningId,
    modeId: prefs.current.modeId,
    defaultModelId: prefs.current.defaultModelId,
    defaultProviderId: prefs.current.defaultProviderId,
    providerBaseURL: prefs.current.providerBaseURL,
    providerBaseURLOwner: prefs.current.providerBaseURLOwner,
    sandboxMode: prefs.current.sandboxMode,
    browserAutoOpen: prefs.current.browserAutoOpen,
    screenshotHotkey: prefs.current.screenshotHotkey,
  });

  const adapterRef = useRef<HarnessAdapter | null>(null);
  const emitRef = useRef<(e: HarnessEvent) => void>(() => {});
  const activeIdRef = useRef(state.activeId);
  activeIdRef.current = state.activeId;
  // Pinned ids parsed once per provider lifetime (the handshake emits
  // one session_created per listed session; re-reading localStorage
  // for each was pure startup waste). Kept in sync by the pin effect.
  const pinnedCacheRef = useRef<Set<string> | null>(null);

  // The emit callback is stable so adapters never capture a stale dispatch.
  emitRef.current = (e: HarnessEvent) => {
    dispatch(e);
    // Settle only when the ACTIVE session ends/fails: a background
    // session finishing must not freeze (and split) the transcript
    // being watched. "failed" settles too — otherwise the caret and
    // tool spinners run forever after an error.
    if (
      e.type === "status_change" &&
      (e.status === "idle" || e.status === "completed" || e.status === "failed") &&
      e.sessionId === activeIdRef.current
    ) {
      dispatch({ type: "ui/settle_streaming" });
    }
    // Transport-level signals (no session): connection state follows the
    // real handshake, and failures become a visible banner instead of an
    // endless skeleton. A created session means the server answered.
    if (e.type === "session_created") {
      dispatch({ type: "ui/set_connection", connection: "open" });
      dispatch({ type: "ui/set_error_banner", message: null });
      // Restore a persisted pin the fresh summary doesn't carry.
      if (pinnedCacheRef.current === null) pinnedCacheRef.current = readPinnedIds();
      if (pinnedCacheRef.current.has(e.sessionId)) {
        dispatch({ type: "ui/pin_session", sessionId: e.sessionId, pinned: true });
      }
    }
    if (e.type === "error" && e.sessionId === "") {
      dispatch({ type: "ui/set_connection", connection: "closed" });
      dispatch({
        type: "ui/set_error_banner",
        message: e.advice ? `${e.message} ${e.advice}` : e.message,
      });
    }
  };

  const buildAdapter = useCallback((): HarnessAdapter => new RealAdapter(), []);

  // Boot the single real transport once. Connection starts as "connecting"
  // and flips to "open" on the first session_created (handshake answered).
  useEffect(() => {
    // Start the SAME instance already handed to consumers via context
    // (created synchronously below): previously the first frame got a
    // stub object with only start/stop, so any pre-connection
    // sendPrompt/decide call would throw.
    if (!adapterRef.current) adapterRef.current = buildAdapter();
    const adapter = adapterRef.current;
    adapter.start((e) => emitRef.current(e));
    return () => {
      adapter.stop();
      adapterRef.current = null;
    };
  }, [buildAdapter]);

  // Persist prefs and reflect them on <html>.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = state.theme;
    root.dataset.density = state.density;
    root.dataset.proseSize = state.proseSize;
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
      proseSize: state.proseSize,
      uiFont: state.uiFont,
      codeFont: state.codeFont,
      modelId: state.modelId,
      permissionId: state.permissionId,
      providerId: state.providerId,
      reasoningId: state.reasoningId,
      modeId: state.modeId,
      defaultModelId: state.defaultModelId,
      defaultProviderId: state.defaultProviderId,
      providerBaseURL: state.providerBaseURL,
      providerBaseURLOwner: state.providerBaseURLOwner,
      sandboxMode: state.sandboxMode,
      browserAutoOpen: state.browserAutoOpen,
      screenshotHotkey: state.screenshotHotkey,
    });
  }, [
    state.theme,
    state.density,
    state.proseSize,
    state.uiFont,
    state.codeFont,
    state.modelId,
    state.permissionId,
    state.providerId,
    state.reasoningId,
    state.modeId,
    state.defaultModelId,
    state.defaultProviderId,
    state.providerBaseURL,
    state.providerBaseURLOwner,
    state.sandboxMode,
    state.browserAutoOpen,
    state.screenshotHotkey,
  ]);

  // Persist pin changes (write only when the set actually changes).
  // NEVER write while the session map is still empty: this effect
  // runs on mount before the handshake's first session_created, and
  // writing "[]" there wiped the persisted pins before the restore
  // path could ever read them (pins never survived a restart).
  useEffect(() => {
    if (Object.keys(state.sessions).length === 0) return;
    const ids = Object.values(state.sessions)
      .filter((s) => s.pinned)
      .map((s) => s.sessionId)
      .sort();
    const next = JSON.stringify(ids);
    pinnedCacheRef.current = new Set(ids);
    try {
      if (localStorage.getItem(PINNED_KEY) !== next) {
        localStorage.setItem(PINNED_KEY, next);
      }
    } catch {
      /* storage unavailable */
    }
  }, [state.sessions]);

  if (!adapterRef.current) adapterRef.current = buildAdapter();
  const adapter = adapterRef.current as HarnessAdapter;
  const value = useMemo<HarnessContextValue>(
    () => ({ state, dispatch, adapter }),
    [state, adapter],
  );
  const stable = useMemo<HarnessStableValue>(
    () => ({ dispatch, adapter }),
    [dispatch, adapter],
  );

  return (
    <HarnessStableContext.Provider value={stable}>
      <HarnessContext.Provider value={value}>{children}</HarnessContext.Provider>
    </HarnessStableContext.Provider>
  );
}

export function useHarness(): HarnessContextValue {
  const ctx = useContext(HarnessContext);
  if (!ctx) throw new Error("useHarness must be used inside <HarnessProvider>");
  return ctx;
}

/** Action-only access (dispatch + adapter) that does not re-render on state changes. */
export function useHarnessActions(): HarnessStableValue {
  const ctx = useContext(HarnessStableContext);
  if (!ctx) throw new Error("useHarnessActions must be used inside <HarnessProvider>");
  return ctx;
}

export { settleStreaming };
