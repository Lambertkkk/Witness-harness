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
import { toast } from "sonner";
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
  getProviderBaseURL,
  setProviderBaseURL,
} from "../lib/models";
import { effectiveSelection, readCustomModels } from "../lib/customModels";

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
  closeToTray: boolean;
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
  // a plugin roster listing the raw id keeps it verbatim, and so
  // does a USER CUSTOM registered under that exact id (the shared
  // effectiveSelection guard must not be bypassed by this migration).
  const isDeepseekUserCustom = (
    readCustomModels()["deepseek"] ?? []
  ).includes("deepseek-v4.1-flash");
  const migratedModelId =
    eff.modelId === "deepseek-v4.1-flash" &&
    effProviderId === "deepseek" &&
    !isDeepseekUserCustom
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
    // Migration: prefs written before the owner marker existed have
    // a baseURL with owner "" — previously discarded on upgrade
    // (silently losing the user's custom endpoint). Adopt it under
    // the saved provider instead. Fall back to the per-provider slot.
    providerBaseURL:
      saved.providerBaseURL ?? getProviderBaseURL(effProviderId) ?? "",
    providerBaseURLOwner:
      typeof saved.providerBaseURLOwner === "string" && saved.providerBaseURLOwner
        ? saved.providerBaseURLOwner
        : saved.providerBaseURL
          ? effProviderId
          : "",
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
    closeToTray: saved.closeToTray !== false,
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
    closeToTray: prefs.current.closeToTray,
  });

  const adapterRef = useRef<HarnessAdapter | null>(null);
  const emitRef = useRef<(e: HarnessEvent) => void>(() => {});
  const activeIdRef = useRef(state.activeId);
  activeIdRef.current = state.activeId;
  // True once the persisted list finished emitting. The handshake
  // creates a fresh session BEFORE listing, so neither "sessions
  // non-empty" nor a cached pin set is a safe restore signal — the
  // pin effect must not write until this flips (it previously wrote
  // "[]" from the fresh session alone and wiped persisted pins).
  const listedRef = useRef(false);
  /** Set on transport death, cleared on the next sessions_listed:
   *  late in-flight events (e.g. pre-disconnect search hits) must
   *  not flip the connection back to "open" or clear the banner. */
  const transportClosedRef = useRef(false);

  // The emit callback is stable so adapters never capture a stale dispatch.
  emitRef.current = (e: HarnessEvent) => {
    dispatch(e);
    // A background session's approval has no card in the visible
    // transcript (nodes are active-session only) — surface it so the
    // user knows to switch and answer it instead of hanging blind.
    if (e.type === "approval_request" && e.sessionId !== activeIdRef.current) {
      toast.warning("另一个会话需要审批确认", {
        description: "切换到该会话即可看到审批卡片并处理。",
      });
    }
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
    if (e.type === "sessions_listed") {
      listedRef.current = true;
      transportClosedRef.current = false;
    }
    // Transport-level signals (no session): connection state follows the
    // real handshake, and failures become a visible banner instead of an
    // endless skeleton. A created session means the server answered —
    // but only during the handshake phase: a later search hit must not
    // flip a genuinely closed connection back to "open".
    if (e.type === "session_created") {
      if (!listedRef.current && !transportClosedRef.current) {
        dispatch({ type: "ui/set_connection", connection: "open" });
        dispatch({ type: "ui/set_error_banner", message: null });
      }
      // Restore a persisted pin the fresh summary doesn't carry.
      // Always read fresh storage here: a cached set could have been
      // poisoned by an early pin-effect write (see listedRef above).
      if (readPinnedIds().has(e.sessionId)) {
        dispatch({ type: "ui/pin_session", sessionId: e.sessionId, pinned: true });
      }
    }
    // A fatal error for the ACTIVE session must settle streaming
    // (spinner/caret/run clock) even if no agent_end follows it —
    // transport death after a turn started otherwise spins forever.
    if (
      e.type === "error" &&
      e.fatal === true &&
      e.sessionId &&
      e.sessionId === activeIdRef.current
    ) {
      dispatch({ type: "ui/settle_streaming" });
    }
    if (e.type === "error" && e.sessionId === "") {
      // Only transport failures mark the connection closed; app-level
      // errors with an empty session (new-session failure, terminal
      // start failure) keep the healthy socket usable. All of them
      // surface as a banner.
      if (e.transport) {
        // Reconnect must re-run the handshake-phase signals below
        // (connection open + banner clear), so forget listing state.
        listedRef.current = false;
        transportClosedRef.current = true;
        dispatch({ type: "ui/set_connection", connection: "closed" });
      }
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

  // Mirror the close-to-tray preference into main (its close handler
  // needs it before any window exists for this setting).
  useEffect(() => {
    window.witness?.setCloseToTray?.(state.closeToTray);
  }, [state.closeToTray]);

  // Keep main's embedded-browser file: fence in sync with the active
  // workspace (user-typed panel navigations take the same path).
  const activeCwd = state.activeId ? state.sessions[state.activeId]?.cwd : undefined;
  useEffect(() => {
    window.witness?.browserSetFileRoots?.(activeCwd ? [activeCwd] : []);
  }, [activeCwd]);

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
      closeToTray: state.closeToTray,
    });
    // Mirror the custom endpoint into its owner's per-provider slot
    // so switching providers away and back restores it instead of
    // the "" every provider-switch dispatch used to install.
    if (state.providerBaseURLOwner && state.providerBaseURLOwner === state.providerId) {
      // Sync even when empty: clearing the URL in Settings must
      // DELETE the per-provider slot, not leave the old endpoint
      // to resurrect on the next provider switch.
      setProviderBaseURL(state.providerId, state.providerBaseURL);
    }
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
    state.closeToTray,
  ]);

  // Persist pin changes (write only when the set actually changes).
  // NEVER write before the persisted list finished emitting: the
  // handshake creates a fresh (unpinned) session first, so a
  // non-empty session map alone still wrote "[]" and wiped pins
  // before the listing (with restore) arrived ~0.5s later. Gating on
  // `listed` closes that window regardless of handshake order.
  useEffect(() => {
    if (!state.listed) return;
    if (Object.keys(state.sessions).length === 0) return;
    const ids = Object.values(state.sessions)
      .filter((s) => s.pinned)
      .map((s) => s.sessionId)
      .sort();
    const next = JSON.stringify(ids);
    try {
      if (localStorage.getItem(PINNED_KEY) !== next) {
        localStorage.setItem(PINNED_KEY, next);
      }
    } catch {
      /* storage unavailable */
    }
  }, [state.sessions, state.listed]);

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
