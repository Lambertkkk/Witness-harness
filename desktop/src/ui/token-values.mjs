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
  overlay: "rgba(0, 0, 0, 0.55)",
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
  overlay: "rgba(24, 24, 27, 0.35)",
};

/* Paper: warm-white light theme (user-approved preview values).
 * Rails sit a shade below the near-white canvas; composer/elevated
 * are pure white cards on it. */
export const paperSurfaces = {
  base: "#e6e3df",
  sidebar: "#f2f0ed",
  canvas: "#faf9f7",
  dock: "#f4f2ef",
  elevated: "#ffffff",
  composer: "#ffffff",
  hover: "#eceae6",
  active: "#e0dcd4",
  overlay: "rgba(24, 24, 27, 0.35)",
};

/* Swiss: print-poster flat — white ground, black rules, one red. */
export const swissSurfaces = {
  base: "#dcdcd8",
  sidebar: "#e9e9e5",
  canvas: "#f4f4f1",
  dock: "#e2e2dd",
  elevated: "#ffffff",
  composer: "#ffffff",
  hover: "#e4e4df",
  active: "#d8d8d2",
  overlay: "rgba(24, 24, 27, 0.35)",
};

/* Graphite line: near-black planes separated by hairlines only. */
export const graphiteSurfaces = {
  base: "#0a0a0c",
  sidebar: "#0f0f11",
  canvas: "#131315",
  dock: "#0d0d0f",
  elevated: "#1a1a1e",
  composer: "#17171a",
  hover: "#1f1f24",
  active: "#282830",
  overlay: "rgba(0, 0, 0, 0.55)",
};

/* Grid: blueprint white — dotted canvas, black rules, ink accent. */
export const gridSurfaces = {
  base: "#e8e8e6",
  sidebar: "#f5f5f3",
  canvas: "#ffffff",
  dock: "#f0f0ed",
  elevated: "#ffffff",
  composer: "#ffffff",
  hover: "#f0f0ec",
  active: "#e6e6e0",
  overlay: "rgba(24, 24, 27, 0.35)",
};

/* Codex: warm stone-black. Canvas is the darkest plane; the sidebar
 * sits a step LIGHTER and the composer two steps up — separation by
 * luminance steps (like the reference), borders almost invisible. */
export const codexSurfaces = {
  base: "#0a0908",
  sidebar: "#211c17",
  canvas: "#0f0e0d",
  dock: "#171410",
  elevated: "#33302b",
  composer: "#2e2a26",
  hover: "#38342f",
  active: "#45403a",
  overlay: "rgba(0, 0, 0, 0.55)",
};

/* Industry: light machine grey, black frames, signal orange. */
export const industrySurfaces = {
  base: "#cfcfca",
  sidebar: "#d8d8d3",
  canvas: "#e4e4df",
  dock: "#d0d0cb",
  elevated: "#efefea",
  composer: "#ecece7",
  hover: "#dbdbd5",
  active: "#c8c8c2",
  overlay: "rgba(24, 24, 27, 0.35)",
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
  muted: "#595959",
};

export const paperText = {
  primary: "#1c1a17",
  secondary: "#4a463f",
  muted: "#6b665d",
};

export const swissText = {
  primary: "#111111",
  secondary: "#3d3d3a",
  muted: "#5f5f58",
};

export const gridText = {
  primary: "#111111",
  secondary: "#44443f",
  muted: "#66665e",
};

export const codexText = {
  primary: "#ece7df",
  secondary: "#b8b1a5",
  muted: "#847d72",
};

export const graphiteText = {
  primary: "#f2f2f3",
  secondary: "#a8a8b3",
  muted: "#71717e",
};

export const industryText = {
  primary: "#141414",
  secondary: "#3f3f3a",
  muted: "#625f56",
};

/* ---- one accent; semantics stay desaturated ---- */
export const darkSemantics = {
  accent: "#e0e0e0",
  accentSoft: "rgb(224 224 224 / 0.14)",
  success: "#6e9b7e",
  warning: "#c9a96a",
  danger: "#ff7a72",
  add: "#6e9b7e",
  addSoft: "rgb(110 155 126 / 0.12)",
  del: "#ff7a72",
  delSoft: "rgb(255 122 114 / 0.12)",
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

export const paperSemantics = {
  accent: "#1c1a17",
  accentSoft: "rgb(28 26 23 / 0.08)",
  success: "#3f7355",
  warning: "#8a6d2f",
  danger: "#a34a4a",
  add: "#3f7355",
  addSoft: "rgb(63 115 85 / 0.12)",
  del: "#a34a4a",
  delSoft: "rgb(163 74 74 / 0.10)",
};

export const swissSemantics = {
  accent: "#e30613",
  accentSoft: "rgb(227 6 19 / 0.08)",
  success: "#1d7a3d",
  warning: "#b7791f",
  danger: "#c81e1e",
  add: "#1d7a3d",
  addSoft: "rgb(29 122 61 / 0.10)",
  del: "#c81e1e",
  delSoft: "rgb(200 30 30 / 0.08)",
};

export const gridSemantics = {
  accent: "#111111",
  accentSoft: "rgb(17 17 17 / 0.06)",
  success: "#14795c",
  warning: "#b7791f",
  danger: "#c0281e",
  add: "#14795c",
  addSoft: "rgb(20 121 92 / 0.10)",
  del: "#c0281e",
  delSoft: "rgb(192 40 30 / 0.08)",
};

export const codexSemantics = {
  accent: "#f0ebe4",
  accentSoft: "rgb(240 235 228 / 0.12)",
  success: "#4cc38a",
  warning: "#e8a33d",
  danger: "#e5534b",
  add: "#4cc38a",
  addSoft: "rgb(76 195 138 / 0.12)",
  del: "#e5534b",
  delSoft: "rgb(229 83 75 / 0.12)",
};

export const graphiteSemantics = {
  accent: "#7d8cff",
  accentSoft: "rgb(125 140 255 / 0.14)",
  success: "#5fbf8f",
  warning: "#d9b46a",
  danger: "#e07a7a",
  add: "#5fbf8f",
  addSoft: "rgb(95 191 143 / 0.12)",
  del: "#e07a7a",
  delSoft: "rgb(224 122 122 / 0.12)",
};

export const industrySemantics = {
  accent: "#ff4d00",
  accentSoft: "rgb(255 77 0 / 0.10)",
  success: "#1e7a46",
  warning: "#b7791f",
  danger: "#c0281e",
  add: "#1e7a46",
  addSoft: "rgb(30 122 70 / 0.12)",
  del: "#c0281e",
  delSoft: "rgb(192 40 30 / 0.10)",
};

/* ---- status dots: 6px, desaturated, never glowing ---- */
export const darkStatus = {
  running: "#34d17b",
  approval: "#c9a96a",
  failed: "#ff7a72",
  completed: "#9a9a9a",
  archived: "#606060",
};

export const lightStatus = {
  running: "#159a52",
  approval: "#8a7333",
  failed: "#8f4f4f",
  completed: "#666666",
  archived: "#9a9a9a",
};

export const paperStatus = {
  running: "#159a52",
  approval: "#8a6d2f",
  failed: "#a34a4a",
  completed: "#666666",
  archived: "#9a9a9a",
};

export const swissStatus = {
  running: "#0a8f46",
  approval: "#b7791f",
  failed: "#c81e1e",
  completed: "#76766e",
  archived: "#b9b9b2",
};

export const gridStatus = {
  running: "#0aa06e",
  approval: "#b7791f",
  failed: "#c0281e",
  completed: "#8b8b84",
  archived: "#c2c2bb",
};

export const codexStatus = {
  running: "#34d17b",
  approval: "#e8a33d",
  failed: "#e5534b",
  completed: "#8f877d",
  archived: "#5a544c",
};

export const graphiteStatus = {
  running: "#2fbf71",
  approval: "#d9b46a",
  failed: "#e07a7a",
  completed: "#71717e",
  archived: "#4a4a55",
};

export const industryStatus = {
  running: "#149a52",
  approval: "#b7791f",
  failed: "#c0281e",
  completed: "#7a7a72",
  archived: "#b5b5ae",
};

/* ---- strokes / shadows ---- */
export const strokes = {
  line: "rgb(255 255 255 / 0.12)",
  lineLight: "rgb(0 0 0 / 0.08)",
  lineStrong: "rgb(255 255 255 / 0.22)",
  lineStrongLight: "rgb(0 0 0 / 0.16)",
  linePaper: "rgb(0 0 0 / 0.09)",
  lineStrongPaper: "rgb(0 0 0 / 0.18)",
  lineSwiss: "rgb(0 0 0 / 0.16)",
  lineStrongSwiss: "rgb(17 17 17 / 0.88)",
  lineGraphite: "rgb(255 255 255 / 0.06)",
  lineStrongGraphite: "rgb(255 255 255 / 0.12)",
  lineIndustry: "rgb(20 20 20 / 0.35)",
  lineStrongIndustry: "rgb(20 20 20 / 0.80)",
  lineGrid: "rgb(0 0 0 / 0.10)",
  lineStrongGrid: "rgb(0 0 0 / 0.28)",
  lineCodex: "rgb(245 240 234 / 0.07)",
  lineStrongCodex: "rgb(245 240 234 / 0.16)",
  innerHighlight: "rgb(255 255 255 / 0.045)",
  innerHighlightLight: "rgb(255 255 255 / 0.9)",
};

export const shadows = {
  card: "0 1px 2px rgb(0 0 0 / 0.30), inset 0 1px 0 rgb(255 255 255 / 0.045)",
  cardLight: "0 1px 2px rgb(0 0 0 / 0.06), inset 0 1px 0 rgb(255 255 255 / 0.9)",
  overlay: "0 12px 40px rgb(0 0 0 / 0.45)",
  overlayLight: "0 12px 40px rgb(0 0 0 / 0.14)",
  cardPaper:
    "0 1px 2px rgb(28 26 23 / 0.07), 0 4px 14px rgb(28 26 23 / 0.05), inset 0 1px 0 rgb(255 255 255 / 0.9)",
  overlayPaper: "0 12px 40px rgb(28 26 23 / 0.14)",
  cardSwiss: "0 1px 0 rgb(0 0 0 / 0.05)",
  cardGraphite: "0 1px 2px rgb(0 0 0 / 0.35)",
  cardIndustry: "0 1px 0 rgb(0 0 0 / 0.08)",
  cardGrid: "0 1px 0 rgb(0 0 0 / 0.04)",
  cardCodex:
    "0 1px 2px rgb(0 0 0 / 0.35), inset 0 1px 0 rgb(245 240 234 / 0.04)",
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
  prose: "18px",
  welcome: "22px",
  hero: "32px",
};

export const fontWeight = { regular: "400", medium: "500", semibold: "600" };

export const fontFamily = {
  ui: '"Inter", "Noto Sans SC", "Microsoft YaHei", "PingFang SC", ui-sans-serif, system-ui, sans-serif',
  code: '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Consolas, "Courier New", ui-monospace, monospace',
};

export const lineHeight = { tight: "1.35", normal: "1.5", code: "1.6", prose: "1.75" };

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
  transcriptMax: "920px",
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
  colorPaper: "rgb(28 26 23 / 0.85)",
  colorSwiss: "rgb(227 6 19 / 0.80)",
  colorGraphite: "rgb(125 140 255 / 0.80)",
  colorIndustry: "rgb(255 77 0 / 0.80)",
  colorGrid: "rgb(17 17 17 / 0.85)",
  colorCodex: "rgb(240 235 228 / 0.75)",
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
    gapBlock: "10px",
    gapTight: "8px",
    prose: "16px",
  },
};

/* Conversation prose size steps (Settings → 对话字号). */
export const proseSizes = { sm: "16px", md: "18px", lg: "20px" };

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

export const paperCode = {
  keyword: "#b8325a",
  string: "#4f7d32",
  number: "#9c6f14",
  comment: "#8f8a80",
  fn: "#2f6391",
};

export const swissCode = {
  keyword: "#d40000",
  string: "#007a3d",
  number: "#111111",
  comment: "#76766e",
  fn: "#0047bb",
};

export const gridCode = {
  keyword: "#111111",
  string: "#14795c",
  number: "#111111",
  comment: "#8b8b84",
  fn: "#111111",
};

export const codexCode = {
  keyword: "#ff8f6b",
  string: "#a7c98a",
  number: "#e8c07d",
  comment: "#8f877d",
  fn: "#e8e2d9",
};

export const graphiteCode = {
  keyword: "#b5a8ff",
  string: "#9ecb8f",
  number: "#d9c08a",
  comment: "#71717e",
  fn: "#8ab4ff",
};

export const industryCode = {
  keyword: "#141414",
  string: "#1e7a46",
  number: "#ff4d00",
  comment: "#7a7a72",
  fn: "#141414",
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
  paper: {
    surfaces: paperSurfaces,
    text: paperText,
    semantics: paperSemantics,
    status: paperStatus,
    code: paperCode,
    line: strokes.linePaper,
    lineStrong: strokes.lineStrongPaper,
    innerHighlight: strokes.innerHighlightLight,
    cardShadow: shadows.cardPaper,
    overlayShadow: shadows.overlayPaper,
  },
  swiss: {
    surfaces: swissSurfaces,
    text: swissText,
    semantics: swissSemantics,
    status: swissStatus,
    code: swissCode,
    line: strokes.lineSwiss,
    lineStrong: strokes.lineStrongSwiss,
    innerHighlight: strokes.innerHighlightLight,
    cardShadow: shadows.cardSwiss,
    overlayShadow: shadows.overlayLight,
  },
  graphite: {
    surfaces: graphiteSurfaces,
    text: graphiteText,
    semantics: graphiteSemantics,
    status: graphiteStatus,
    code: graphiteCode,
    line: strokes.lineGraphite,
    lineStrong: strokes.lineStrongGraphite,
    innerHighlight: strokes.innerHighlight,
    cardShadow: shadows.cardGraphite,
    overlayShadow: shadows.overlay,
  },
  industry: {
    surfaces: industrySurfaces,
    text: industryText,
    semantics: industrySemantics,
    status: industryStatus,
    code: industryCode,
    line: strokes.lineIndustry,
    lineStrong: strokes.lineStrongIndustry,
    innerHighlight: strokes.innerHighlightLight,
    cardShadow: shadows.cardIndustry,
    overlayShadow: shadows.overlayPaper,
  },
  grid: {
    surfaces: gridSurfaces,
    text: gridText,
    semantics: gridSemantics,
    status: gridStatus,
    code: gridCode,
    line: strokes.lineGrid,
    lineStrong: strokes.lineStrongGrid,
    innerHighlight: strokes.innerHighlightLight,
    cardShadow: shadows.cardGrid,
    overlayShadow: shadows.overlayLight,
  },
  codex: {
    surfaces: codexSurfaces,
    text: codexText,
    semantics: codexSemantics,
    status: codexStatus,
    code: codexCode,
    line: strokes.lineCodex,
    lineStrong: strokes.lineStrongCodex,
    innerHighlight: strokes.innerHighlight,
    cardShadow: shadows.cardCodex,
    overlayShadow: shadows.overlay,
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
