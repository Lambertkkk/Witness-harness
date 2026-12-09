/**
 * ============================================================================
 * L0 — DESIGN TOKENS. THE ONLY FILE ALLOWED TO CONTAIN STYLE LITERALS.
 * ============================================================================
 *
 * Everything visual in this app resolves to a value declared here. `check:ui`
 * fails the build if a hex, an rgb(), a radius literal, a shadow literal or a
 * Tailwind arbitrary value (`bg-[...]`) appears anywhere else.
 *
 * Two consumers, one source:
 *   1. `tokens.css` is GENERATED from this file (see scripts/build-tokens.mjs).
 *   2. Components that need a number in JS (xterm theme, canvas, inline style)
 *      import the TS constants — never re-typing the hex.
 *
 * ## Relationship to the DSH design system
 *
 * DSH names its theme layer `--dsw-alias-*` and its own guidance is explicit:
 * reference the host's semantic tokens instead of writing literal colours, and
 * copy spacing / type / row patterns from an existing host page of the same
 * kind. Its client UI packages are Cordis slot plugins and must NOT be imported
 * as libraries, so we take the *language* (token names, scales, semantics) and
 * not the code. `aliasMap()` below records the correspondence, so aligning with
 * DSH later is a rename rather than a rewrite.
 *
 * Adding a colour means adding it here and nowhere else.
 */

/* ---------------------------------------------------------------------------
 * Surfaces. Dark is the reference ladder: five steps, each perceptibly apart.
 * A column owns one surface; structural segments never paint their own.
 * ------------------------------------------------------------------------- */


const darkSurfaces: SurfaceScale = {
  base: "#101114",
  sidebar: "#14161a",
  canvas: "#1b1d22",
  dock: "#23262c",
  elevated: "#2b2f36",
  composer: "#343941",
  hover: "#33373f",
  active: "#3b4049",
};

const lightSurfaces: SurfaceScale = {
  base: "#ffffff",
  sidebar: "#eef0f3",
  canvas: "#f8f9fb",
  dock: "#f2f4f7",
  elevated: "#ffffff",
  composer: "#ffffff",
  hover: "#e6e9ee",
  active: "#dde1e7",
};

/* ---------------------------------------------------------------------------
 * Text: exactly three tiers. More tiers is how hierarchy turns to noise.
 * ------------------------------------------------------------------------- */


const darkText: TextScale = {
  primary: "#e6e8eb",
  secondary: "#8a93a0",
  muted: "#5c6572",
};

const lightText: TextScale = {
  primary: "#16181d",
  secondary: "#5d6673",
  muted: "#8b93a0",
};

/* ---------------------------------------------------------------------------
 * Accent + semantics. One accent only; success/warning/danger are desaturated
 * so they never shout louder than the accent.
 * ------------------------------------------------------------------------- */


const darkSemantics: Semantics = {
  accent: "#7c9cbf",
  accentSoft: "rgb(124 156 191 / 0.14)",
  success: "#6e9b7e",
  warning: "#c9a96a",
  danger: "#b87070",
  add: "#6e9b7e",
  addSoft: "rgb(110 155 126 / 0.12)",
  del: "#b07070",
  delSoft: "rgb(176 112 112 / 0.12)",
};

const lightSemantics: Semantics = {
  accent: "#3f5f83",
  accentSoft: "rgb(63 95 131 / 0.10)",
  success: "#3f7355",
  warning: "#8a7333",
  danger: "#8f4f4f",
  add: "#3f7355",
  addSoft: "rgb(63 115 85 / 0.10)",
  del: "#8f4f4f",
  delSoft: "rgb(143 79 79 / 0.10)",
};

/* ---------------------------------------------------------------------------
 * Status dots. Five states, 6px, desaturated, never glowing.
 * ------------------------------------------------------------------------- */


const darkStatus: StatusColors = {
  running: "#7c9cbf",
  approval: "#c9a96a",
  failed: "#b87070",
  completed: "#6e7a86",
  archived: "#4a515b",
};

const lightStatus: StatusColors = {
  running: "#3f5f83",
  approval: "#8a7333",
  failed: "#8f4f4f",
  completed: "#5d6673",
  archived: "#9aa2ad",
};

/* ---------------------------------------------------------------------------
 * Strokes, highlights, shadows. Two shadow tiers, never a coloured glow.
 * ------------------------------------------------------------------------- */
export const strokes = {
  /** Default 1px hairline. */
  line: "rgb(255 255 255 / 0.07)",
  lineLight: "rgb(0 0 0 / 0.08)",
  /** Emphasis / focus hairline. */
  lineStrong: "rgb(255 255 255 / 0.14)",
  lineStrongLight: "rgb(0 0 0 / 0.16)",
  /** 1px inner highlight on the top edge of a raised block. */
  innerHighlight: "rgb(255 255 255 / 0.045)",
  innerHighlightLight: "rgb(255 255 255 / 0.9)",
};

export const shadows = {
  card: "0 1px 2px rgb(0 0 0 / 0.30), inset 0 1px 0 rgb(255 255 255 / 0.045)",
  cardLight: "0 1px 2px rgb(0 0 0 / 0.06), inset 0 1px 0 rgb(255 255 255 / 0.9)",
  overlay: "0 12px 40px rgb(0 0 0 / 0.45)",
  overlayLight: "0 12px 40px rgb(0 0 0 / 0.14)",
};

/* ---------------------------------------------------------------------------
 * Radius: four steps. `composer` is the single documented exception.
 * ------------------------------------------------------------------------- */
export const radius = {
  chip: "6px",
  control: "8px",
  block: "10px",
  composer: "14px",
  pill: "999px",
};

/* ---------------------------------------------------------------------------
 * Spacing grid: 4 / 8 / 12 / 16 / 24. Nothing else.
 * ------------------------------------------------------------------------- */
export const space = {
  1: "4px",
  2: "8px",
  3: "12px",
  4: "16px",
  6: "24px",
};

/* ---------------------------------------------------------------------------
 * Type scale: 10 / 11 / 12 / 13 / 15 / 22. Six steps only.
 * ------------------------------------------------------------------------- */
export const fontSize = {
  caption: "10px",
  group: "11px",
  meta: "12px",
  body: "13px",
  section: "15px",
  welcome: "22px",
};

export const fontWeight = {
  regular: "400",
  medium: "500",
  semibold: "600",
};

export const fontFamily = {
  ui: '"Inter", "Noto Sans SC", ui-sans-serif, system-ui, sans-serif',
  code: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
};

export const lineHeight = { tight: "1.35", normal: "1.5", code: "1.6" };

/* ---------------------------------------------------------------------------
 * Motion: 150ms, one easing. Hover changes background and border only.
 * ------------------------------------------------------------------------- */
export const motion = {
  durFast: "150ms",
  durBase: "150ms",
  durSlow: "200ms",
  ease: "cubic-bezier(0.2, 0.8, 0.2, 1)",
};

/* ---------------------------------------------------------------------------
 * Control sizes. Components reference these; the grid constitution depends
 * on heads and feet being equal in all three columns.
 * ------------------------------------------------------------------------- */
export const size = {
  colHead: "44px",
  colFoot: "32px",
  sidebarWidth: "260px",
  centerMin: "0px",
  dockWidth: "380px",
  dockMin: "280px",
  dockMax: "760px",
  sidebarItem: "32px",
  sidebarItemRadius: "6px",
  sidebarItemPadX: "10px",
  iconButton: "28px",
  iconSize: "16px",
  iconStroke: "1.5",
  chip: "32px",
  composerMin: "72px",
  composerPadY: "14px",
  composerPadX: "16px",
  blockPadY: "14px",
  blockPadX: "16px",
  titlebar: "38px",
  groupTitleLetterSpacing: "0.06em",
};

/** Vertical rhythm inside the transcript: exactly four steps exist. */
export const rhythm = {
  /** block → block */
  block: "16px",
  /** heading → body, body → code */
  tight: "12px",
};

/* ---------------------------------------------------------------------------
 * Density: two profiles. Compact shrinks heights and type, never colours.
 * ------------------------------------------------------------------------- */


export const densities = {
  comfortable: {
    colHead: size.colHead,
    colFoot: size.colFoot,
    sidebarItem: size.sidebarItem,
    composerMin: size.composerMin,
    body: fontSize.body,
    meta: fontSize.meta,
    code: "12.5px",
  },
  compact: {
    colHead: "38px",
    colFoot: "28px",
    sidebarItem: "28px",
    composerMin: "60px",
    block: "10px",
    body: "12.5px",
    meta: "11.5px",
    code: "12px",
  },
};

/* ---------------------------------------------------------------------------
 * Bundled themes. This is what scripts/build-tokens.mjs serialises to CSS.
 * ------------------------------------------------------------------------- */




export const themes = {
  dark: {
    surfaces: darkSurfaces,
    text: darkText,
    semantics: darkSemantics,
    status: darkStatus,
    line: strokes.line,
    lineStrong: strokes.lineStrong,
    innerHighlight: strokes.innerHighlight,
    cardShadow: shadows.card,
    overlayShadow: shadows.overlay,
  },
  light: {
    surfaces: lightSurfaces,
    text: lightText,
    semantics: lightSemantics,
    status: lightStatus,
    line: strokes.lineLight,
    lineStrong: strokes.lineStrongLight,
    innerHighlight: strokes.innerHighlightLight,
    cardShadow: shadows.cardLight,
    overlayShadow: shadows.overlayLight,
  },
};

/** Flat lookup used by JS consumers (xterm, canvas) for a given theme. */
export function resolveTheme(name: ThemeName) {
  const t = themes[name];
  return {
    background: t.surfaces.base,
    surface: t.surfaces.canvas,
    foreground: t.text.primary,
    muted: t.text.muted,
    accent: t.semantics.accent,
    selection: t.semantics.accentSoft,
    cardShadow: t.cardShadow,
    overlayShadow: t.overlayShadow,
  };
}

/* ---------------------------------------------------------------------------
 * DSH parity map.
 *
 * The host's theme layer exposes `--dsw-alias-*` tokens. We keep the same
 * *semantics* under our own names so a future alignment is a mechanical rename
 * (this table drives it) rather than a re-design. Nothing here is imported from
 * DSH; it is a naming contract only.
 * ------------------------------------------------------------------------- */
export const aliasMap = {
  "--color-canvas": "--dsw-alias-bg-base",
  "--color-elevated": "--dsw-alias-bg-elevated",
  "--color-hover": "--dsw-alias-bg-hover",
  "--color-primary": "--dsw-alias-text-primary",
  "--color-secondary": "--dsw-alias-text-secondary",
  "--color-muted": "--dsw-alias-text-tertiary",
  "--color-line": "--dsw-alias-border-base",
  "--color-line-strong": "--dsw-alias-border-strong",
  "--color-accent": "--dsw-alias-accent",
  "--color-danger": "--dsw-alias-danger",
};

/**
 * Rules inherited from the host's design guidance, recorded here because they
 * are enforced by review, not by the checker:
 *
 *  1. Reference semantic tokens, never literal colours (artwork excepted).
 *  2. Copy spacing, type sizes and row patterns from an existing surface
 *     instead of inventing new values — that is what keeps one rhythm.
 *  3. Never import a host UI package as a module; wrap or re-implement locally.
 *  4. One accent colour; status colours stay desaturated so they never
 *     out-shout the accent.
 */
export const designRules = [
  "semantic-tokens-only",
  "reuse-host-rhythm",
  "no-host-imports",
  "single-accent",
];
