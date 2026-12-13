/**
 * ============================================================================
 * L0 — DESIGN TOKENS (typed surface over token-values.mjs).
 * ============================================================================
 *
 * Values live in `token-values.mjs` so both the app and `scripts/build-tokens.mjs`
 * read the same numbers. This file adds the TypeScript contracts only.
 *
 * `check:ui` fails the build if a style literal appears anywhere outside the
 * design-token layer. The CSS is a generated artifact, never hand-edited.
 *
 * ## Relationship to the DSH design system
 *
 * DSH names its theme layer `--dsw-alias-*` and its own guidance is explicit:
 * reference semantic tokens, never literal colours; copy spacing / type / row
 * patterns from an existing host surface. Its client UI packages are Cordis
 * slot plugins and must NOT be imported as libraries. We take the *language*
 * (token names, scales, semantics) and not the code — `aliasMap` records the
 * correspondence so alignment later is a rename, not a redesign.
 */

import {
  aliasMap,
  darkSemantics,
  darkStatus,
  darkSurfaces,
  darkText,
  densities,
  designRules,
  fontFamily,
  fontSize,
  fontWeight,
  lineHeight,
  layout,
  focus,
  overlayShadows,
  lightSemantics,
  lightStatus,
  lightSurfaces,
  lightText,
  motion,
  paperSemantics,
  paperStatus,
  paperSurfaces,
  paperText,
  swissSemantics,
  swissStatus,
  swissSurfaces,
  swissText,
  graphiteSemantics,
  graphiteStatus,
  graphiteSurfaces,
  graphiteText,
  industrySemantics,
  industryStatus,
  industrySurfaces,
  industryText,
  gridSemantics,
  gridStatus,
  gridSurfaces,
  gridText,
  codexSemantics,
  codexStatus,
  codexSurfaces,
  codexText,
  proseSizes,
  radius,
  rhythm,
  shadows,
  size,
  space,
  strokes,
  themes,
} from "./token-values.mjs";

export interface SurfaceScale {
  base: string;
  sidebar: string;
  canvas: string;
  dock: string;
  elevated: string;
  composer: string;
  hover: string;
  active: string;
}

export interface TextScale {
  primary: string;
  secondary: string;
  muted: string;
}

export interface Semantics {
  accent: string;
  accentSoft: string;
  success: string;
  warning: string;
  danger: string;
  add: string;
  addSoft: string;
  del: string;
  delSoft: string;
}

export interface StatusColors {
  running: string;
  approval: string;
  failed: string;
  completed: string;
  archived: string;
}

export interface DensityProfile {
  colHead: string;
  colFoot: string;
  sidebarItem: string;
  composerMin: string;
  body: string;
  meta: string;
  code: string;
}

export interface CodeColors {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  fn: string;
}

export type ThemeName =
  | "dark"
  | "light"
  | "paper"
  | "swiss"
  | "graphite"
  | "industry"
  | "grid"
  | "codex";

export interface Theme {
  surfaces: SurfaceScale;
  text: TextScale;
  semantics: Semantics;
  status: StatusColors;
  code: CodeColors;
  line: string;
  lineStrong: string;
  innerHighlight: string;
  cardShadow: string;
  overlayShadow: string;
}

/* Re-export the values with their TS contracts. */
export {
  aliasMap,
  darkSemantics,
  darkStatus,
  darkSurfaces,
  darkText,
  densities,
  designRules,
  fontFamily,
  fontSize,
  fontWeight,
  lineHeight,
  layout,
  focus,
  overlayShadows,
  lightSemantics,
  lightStatus,
  lightSurfaces,
  lightText,
  motion,
  paperSemantics,
  paperStatus,
  paperSurfaces,
  paperText,
  swissSemantics,
  swissStatus,
  swissSurfaces,
  swissText,
  graphiteSemantics,
  graphiteStatus,
  graphiteSurfaces,
  graphiteText,
  industrySemantics,
  industryStatus,
  industrySurfaces,
  industryText,
  gridSemantics,
  gridStatus,
  gridSurfaces,
  gridText,
  codexSemantics,
  codexStatus,
  codexSurfaces,
  codexText,
  proseSizes,
  radius,
  rhythm,
  shadows,
  size,
  space,
  strokes,
  themes,
};

export type DensityName = keyof typeof densities;
export type ProseSizeName = keyof typeof proseSizes;

/** Flat lookup used by JS consumers (xterm, canvas) for a given theme. */
export function resolveTheme(name: ThemeName) {
  const t = themes[name];
  return {
    background: t.surfaces.base,
    surface: t.surfaces.canvas,
    dock: t.surfaces.dock,
    foreground: t.text.primary,
    muted: t.text.muted,
    accent: t.semantics.accent,
    selection: t.semantics.accentSoft,
    cardShadow: t.cardShadow,
    overlayShadow: t.overlayShadow,
  };
}
