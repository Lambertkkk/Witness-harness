/**
 * Raw token VALUES — plain JavaScript, no TypeScript syntax.
 *
 * Split out of `tokens.ts` so both the app (typed) and the CSS generator
 * (untyped, run directly by Node) import the same numbers. Editing values here
 * is editing the design system; `tokens.ts` only adds types on top.
 */

/* ---- surfaces: five-step ladder, each step perceptibly apart ----
 * Dark order (brightest last): base < sidebar < dock < canvas <
 * composer < elevated. The dock sits one step above the sidebar —
 * near-black, per user request — below the canvas it frames. The
 * composer sits just above the canvas (near-flush, defined by its
 * border) instead of floating as the lightest surface. */
export const darkSurfaces = {
  base: "#050505",
  sidebar: "#0d0d0d",
  canvas: "#202020",
  dock: "#131313",
  elevated: "#303030",
  composer: "#282828",
  hover: "#3f3f3f",
  active: "#4d4d4d",
};

export const lightSurfaces = {
  base: "#dadada",
  sidebar: "#e1e1e1",
  canvas: "#efefef",
  dock: "#e8e8e8",
  elevated: "#f6f6f6",
  composer: "#ffffff",
  hover: "#e4e4e4",
  active: "#d7d7d7",
};

/* ---- text: exactly three tiers ---- */
export const darkText = {
  primary: "#ffffff",
  // Scheme 2 (user-picked): raise the two lower tiers one step so
  // secondary/muted copy stays legible on the dark surfaces.
  secondary: "#d9d9d9",
  muted: "#ababab",
};

export const lightText = {
  primary: "#171717",
  secondary: "#444444",
  muted: "#6e6e6e",
};

/* ---- one accent; semantics stay desaturated ---- */
export const darkSemantics = {
  accent: "#e0e0e0",
  accentSoft: "rgb(224 224 224 / 0.14)",
  success: "#6e9b7e",
  warning: "#c9a96a",
  danger: "#b87070",
  add: "#6e9b7e",
  addSoft: "rgb(110 155 126 / 0.12)",
  del: "#b07070",
  delSoft: "rgb(176 112 112 / 0.12)",
};

export const lightSemantics = {
  accent: "#262626",
  accentSoft: "rgb(38 38 38 / 0.10)",
  success: "#3f7355",
  warning: "#8a7333",
  danger: "#8f4f4f",
  add: "#3f7355",
  addSoft: "rgb(63 115 85 / 0.10)",
  del: "#8f4f4f",
  delSoft: "rgb(143 79 79 / 0.10)",
};

/* ---- status dots: 6px, desaturated, never glowing ---- */
export const darkStatus = {
  running: "#e0e0e0",
  approval: "#c9a96a",
  failed: "#b87070",
  completed: "#9a9a9a",
  archived: "#606060",
};

export const lightStatus = {
  running: "#262626",
  approval: "#8a7333",
  failed: "#8f4f4f",
  completed: "#666666",
  archived: "#9a9a9a",
};

/* ---- strokes / shadows ---- */
export const strokes = {
  line: "rgb(255 255 255 / 0.12)",
  lineLight: "rgb(0 0 0 / 0.08)",
  lineStrong: "rgb(255 255 255 / 0.22)",
  lineStrongLight: "rgb(0 0 0 / 0.16)",
  innerHighlight: "rgb(255 255 255 / 0.045)",
  innerHighlightLight: "rgb(255 255 255 / 0.9)",
};

export const shadows = {
  card: "0 1px 2px rgb(0 0 0 / 0.30), inset 0 1px 0 rgb(255 255 255 / 0.045)",
  cardLight: "0 1px 2px rgb(0 0 0 / 0.06), inset 0 1px 0 rgb(255 255 255 / 0.9)",
  overlay: "0 12px 40px rgb(0 0 0 / 0.45)",
  overlayLight: "0 12px 40px rgb(0 0 0 / 0.14)",
};

/* ---- radius: four steps; composer is the one exception ---- */
export const radius = {
  chip: "6px",
  control: "8px",
  block: "10px",
  composer: "16px",
  pill: "999px",
};

/* ---- spacing grid: 4 / 8 / 12 / 16 / 24 ---- */
export const space = { 1: "4px", 2: "8px", 3: "12px", 4: "16px", 6: "24px" };

/* ---- type scale: 11 / 12 / 12.5 / 14 / 16 / 22 / 32 ---- */
export const fontSize = {
  caption: "11px",
  group: "12px",
  meta: "12.5px",
  body: "14px",
  section: "16px",
  welcome: "22px",
  hero: "32px",
};

export const fontWeight = { regular: "400", medium: "500", semibold: "600" };

export const fontFamily = {
  ui: '"Inter", "Noto Sans SC", "Microsoft YaHei", "PingFang SC", ui-sans-serif, system-ui, sans-serif',
  code: '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Consolas, "Courier New", ui-monospace, monospace',
};

export const lineHeight = { tight: "1.35", normal: "1.5", code: "1.6" };

/* ---- motion ---- */
export const motion = {
  durFast: "150ms",
  durBase: "150ms",
  durSlow: "200ms",
  ease: "cubic-bezier(0.2, 0.8, 0.2, 1)",
};

/* ---- control sizes ---- */
export const size = {
  colHead: "44px",
  colFoot: "46px",
  sidebarWidth: "260px",
  dockWidth: "380px",
  dockMin: "280px",
  dockMax: "760px",
  sidebarItem: "32px",
  sidebarItemRadius: "6px",
  sidebarItemPadX: "10px",
  iconButton: "28px",
  iconSize: "16px",
  iconSizeSm: "14px",
  iconSizeLg: "20px",
  iconStroke: "1.5",
  chip: "32px",
  composerMin: "72px",
  composerPadY: "14px",
  composerPadX: "16px",
  blockPadY: "12px",
  blockPadX: "14px",
  titlebar: "38px",
  groupTitleLetterSpacing: "0.06em",
};

/* ---- vertical rhythm: exactly four steps ---- */
export const rhythm = { block: "12px", tight: "12px" };

/* ---- layout widths / heights used by floating surfaces ------------------- */
export const layout = {
  transcriptMax: "880px",
  welcomeMax: "820px",
  paletteMax: "520px",
  settingsMax: "760px",
  popoverMin: "160px",
  selectMin: "160px",
  tooltipMax: "320px",
  emptyMax: "240px",
  menuMaxHeight: "320px",
  dialogMax: "560px",
  dialogMaxHeight: "calc(100vh - 48px)",
  indicator: "2px",
  caretWidth: "2px",
  radiusTiny: "3px",
};

/* ---- overlay shadows for floating surfaces ------------------------------- */
export const overlayShadows = {
  tooltip: "0 4px 16px rgb(0 0 0 / 0.28)",
  menu: "0 8px 28px rgb(0 0 0 / 0.34)",
  dialog: "0 24px 64px rgb(0 0 0 / 0.5)",
};

/* ---- focus: ONE ring for the whole product ------------------------------- */
export const focus = {
  width: "2px",
  offset: "1px",
  /* Painted with the accent at reduced strength so it reads as a cue, not a
     second accent colour. Hover never shows it; only :focus-visible does. */
  colorDark: "rgb(224 224 224 / 0.75)",
  colorLight: "rgb(38 38 38 / 0.85)",
};

/* ---- density profiles ---- */
export const densities = {
  comfortable: {
    colHead: "44px",
    colFoot: "46px",
    sidebarItem: "32px",
    composerMin: "72px",
    body: "14px",
    meta: "12.5px",
    code: "13px",
  },
  compact: {
    colHead: "38px",
    colFoot: "38px",
    sidebarItem: "28px",
    composerMin: "60px",
    body: "13px",
    meta: "12px",
    code: "12.5px",
  },
};

/* ---- code syntax tones: five vivid-but-balanced colours, text only ---- */
export const darkCode = {
  keyword: "#f08a9b",
  string: "#9fdc8f",
  number: "#eec27a",
  comment: "#9a9a9a",
  fn: "#84bdf2",
};

export const lightCode = {
  keyword: "#c2435a",
  string: "#5d8a3c",
  number: "#9c6f14",
  comment: "#8f8f8f",
  fn: "#3f6f9f",
};

/* ---- bundled themes ---- */
export const themes = {
  dark: {
    surfaces: darkSurfaces,
    text: darkText,
    semantics: darkSemantics,
    status: darkStatus,
    code: darkCode,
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
    code: lightCode,
    line: strokes.lineLight,
    lineStrong: strokes.lineStrongLight,
    innerHighlight: strokes.innerHighlightLight,
    cardShadow: shadows.cardLight,
    overlayShadow: shadows.overlayLight,
  },
};

/* ---- DSH parity: host token → our token ---- */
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

export const designRules = [
  "semantic-tokens-only",
  "reuse-host-rhythm",
  "no-host-imports",
  "single-accent",
];
