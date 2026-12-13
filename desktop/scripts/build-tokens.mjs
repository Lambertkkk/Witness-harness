#!/usr/bin/env node
/**
 * Generate src/styles/tokens.css from src/ui/tokens.ts.
 *
 * tokens.ts is the single source of truth; the CSS is a build artifact so the
 * two can never drift. Run via `pnpm tokens` (also part of `pnpm build`).
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";


const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tokensTs = join(root, "src", "ui", "tokens.ts");
const outFile = join(root, "src", "styles", "tokens.css");

/**
 * Load tokens.ts without a build step.
 *
 * The file is deliberately written so that stripping its TypeScript syntax
 * yields valid ESM: only `interface`/`type` blocks and `as const` need to go.
 * This keeps the generator dependency-free (no esbuild path lookup, no ts-node).
 */
async function loadTokens() {
  // Values live in plain .mjs; tokens.ts re-exports them with TS types.
  const values = join(root, "src", "ui", "token-values.mjs");
  const mod = await import(`file://${values.replace(/\\/g, "/")}?t=${Date.now()}`);
  return mod;
}

function cssVars(theme, focusColor, focus) {
  const lines = [];
  const s = theme.surfaces;
  lines.push(`  --color-base: ${s.base};`);
  lines.push(`  --color-sidebar: ${s.sidebar};`);
  lines.push(`  --color-canvas: ${s.canvas};`);
  lines.push(`  --color-dock: ${s.dock};`);
  lines.push(`  --color-elevated: ${s.elevated};`);
  lines.push(`  --color-composer: ${s.composer};`);
  lines.push(`  --color-hover: ${s.hover};`);
  lines.push(`  --color-active: ${s.active};`);
  lines.push(`  --color-surface: ${s.canvas};`);
  lines.push(`  --color-overlay: ${s.overlay};`);
  lines.push("");
  lines.push(`  --color-primary: ${theme.text.primary};`);
  lines.push(`  --color-secondary: ${theme.text.secondary};`);
  lines.push(`  --color-muted: ${theme.text.muted};`);
  lines.push("");
  const m = theme.semantics;
  lines.push(`  --code-keyword: ${theme.code.keyword};`);
  lines.push(`  --code-string: ${theme.code.string};`);
  lines.push(`  --code-number: ${theme.code.number};`);
  lines.push(`  --code-comment: ${theme.code.comment};`);
  lines.push(`  --code-fn: ${theme.code.fn};`);
  lines.push(`  --color-accent: ${m.accent};`);
  lines.push(`  --color-accent-soft: ${m.accentSoft};`);
  lines.push(`  --color-success: ${m.success};`);
  lines.push(`  --color-warning: ${m.warning};`);
  lines.push(`  --color-danger: ${m.danger};`);
  lines.push(`  --color-add: ${m.add};`);
  lines.push(`  --color-add-soft: ${m.addSoft};`);
  lines.push(`  --color-del: ${m.del};`);
  lines.push(`  --color-del-soft: ${m.delSoft};`);
  lines.push("");
  const st = theme.status;
  lines.push(`  --dot-running: ${st.running};`);
  lines.push(`  --dot-approval: ${st.approval};`);
  lines.push(`  --dot-failed: ${st.failed};`);
  lines.push(`  --dot-completed: ${st.completed};`);
  lines.push(`  --dot-archived: ${st.archived};`);
  lines.push("");
  lines.push(`  --color-line: ${theme.line};`);
  lines.push(`  --color-line-strong: ${theme.lineStrong};`);
  lines.push(`  --color-inner-highlight: ${theme.innerHighlight};`);
  lines.push(`  --shadow-card: ${theme.cardShadow};`);
  lines.push(`  --shadow-overlay: ${theme.overlayShadow};`);
  lines.push("");
  lines.push(`  --focus-width: ${focus.width};`);
  lines.push(`  --focus-offset: ${focus.offset};`);
  lines.push(`  --focus-color: ${focusColor};`);
  return lines.join("\n");
}

function main() {
  if (!existsSync(tokensTs)) {
    console.error(`[tokens] missing ${tokensTs}`);
    process.exit(1);
  }
  loadTokens().then((T) => {
    const { themes, radius, space, fontSize, fontWeight, fontFamily, lineHeight, motion, size, rhythm, densities, layout, overlayShadows, focus, proseSizes } = T;

    const out = `/* ==========================================================================
   GENERATED FILE — DO NOT EDIT.
   Source: src/ui/tokens.ts  ·  Regenerate: pnpm tokens
   ========================================================================== */

@theme {
  --font-ui: ${fontFamily.ui};
  --font-code: ${fontFamily.code};
  --font-size-caption: ${fontSize.caption};
  --font-size-group: ${fontSize.group};
  --font-size-meta: ${fontSize.meta};
  --font-size-body: ${fontSize.body};
  --font-size-section: ${fontSize.section};
  --font-size-prose: ${fontSize.prose};
  --font-size-welcome: ${fontSize.welcome};
  --font-size-hero: ${fontSize.hero};
  --font-weight-regular: ${fontWeight.regular};
  --font-weight-medium: ${fontWeight.medium};
  --font-weight-semibold: ${fontWeight.semibold};
  --line-height-tight: ${lineHeight.tight};
  --line-height-normal: ${lineHeight.normal};
  --line-height-code: ${lineHeight.code};
  --line-height-prose: ${lineHeight.prose};
  --radius-chip: ${radius.chip};
  --radius-control: ${radius.control};
  --radius-block: ${radius.block};
  --radius-card: ${radius.block};
  --radius-composer: ${radius.composer};
  --radius-pill: ${radius.pill};
  --spacing-1: ${space[1]};
  --spacing-2: ${space[2]};
  --spacing-3: ${space[3]};
  --spacing-4: ${space[4]};
  --spacing-6: ${space[6]};
  --ease-out: ${motion.ease};
  --dur-fast: ${motion.durFast};
  --dur-base: ${motion.durBase};
  --dur-slow: ${motion.durSlow};
}

/* ---- dark (reference) ---- */
:root {
  color-scheme: dark;

${cssVars(themes.dark, focus.colorDark, focus)}

  /* control sizes */
  --col-head-height: ${size.colHead};
  --col-foot-height: ${size.colFoot};
  --sidebar-width: ${size.sidebarWidth};
  --dock-width: ${size.dockWidth};
  --dock-min-width: ${size.dockMin};
  --dock-max-width: ${size.dockMax};
  --sidebar-item-height: ${size.sidebarItem};
  --sidebar-item-radius: ${size.sidebarItemRadius};
  --sidebar-item-pad-x: ${size.sidebarItemPadX};
  --icon-button-size: ${size.iconButton};
  --icon-size: ${size.iconSize};
  --icon-size-sm: ${size.iconSizeSm};
  --icon-size-lg: ${size.iconSizeLg};
  --chip-height: ${size.chip};
  --composer-min-height: ${size.composerMin};
  --composer-pad-y: ${size.composerPadY};
  --composer-pad-x: ${size.composerPadX};
  --block-pad-y: ${size.blockPadY};
  --block-pad-x: ${size.blockPadX};
  --titlebar-height: ${size.titlebar};
  --group-title-letter-spacing: ${size.groupTitleLetterSpacing};

  /* layout maxima / minima */
  --transcript-max: ${layout.transcriptMax};
  --welcome-max: ${layout.welcomeMax};
  --palette-max: ${layout.paletteMax};
  --settings-max: ${layout.settingsMax};
  --popover-min: ${layout.popoverMin};
  --tooltip-max: ${layout.tooltipMax};
  --empty-max: ${layout.emptyMax};
  --menu-max-height: ${layout.menuMaxHeight};
  --dialog-max: ${layout.dialogMax};
  --dialog-max-height: ${layout.dialogMaxHeight};
  --indicator: ${layout.indicator};
  --select-min: ${layout.selectMin};
  --caret-width: ${layout.caretWidth};
  --radius-tiny: ${layout.radiusTiny};
  --shadow-tooltip: ${overlayShadows.tooltip};
  --shadow-menu: ${overlayShadows.menu};
  --shadow-dialog: ${overlayShadows.dialog};

  /* vertical rhythm: exactly four steps */
  --gap-block: ${rhythm.block};
  --gap-tight: ${rhythm.tight};

  /* structural segments never paint themselves */
  --col-segment-bg: transparent;

  --ui-font-family: var(--font-ui);
  --ui-font-size: ${fontSize.body};
  --ui-line-height: ${lineHeight.normal};
  --code-font-family: var(--font-code);
  --code-font-size: ${densities.comfortable.code};
  --code-line-height: ${lineHeight.code};
}

/* ---- light ---- */
[data-theme="light"] {
  color-scheme: light;

${cssVars(themes.light, focus.colorLight, focus)}
}

/* ---- paper ---- */
[data-theme="paper"] {
  color-scheme: light;

${cssVars(themes.paper, focus.colorPaper ?? focus.colorLight, focus)}
}

/* ---- swiss ---- */
[data-theme="swiss"] {
  color-scheme: light;
  --radius-chip: 2px;
  --radius-control: 2px;
  --radius-block: 2px;
  --radius-card: 2px;
  --radius-composer: 2px;

${cssVars(themes.swiss, focus.colorSwiss ?? focus.colorLight, focus)}
}

/* ---- graphite ---- */
[data-theme="graphite"] {
  color-scheme: dark;

${cssVars(themes.graphite, focus.colorGraphite ?? focus.colorDark, focus)}
}

/* ---- industry ---- */
[data-theme="industry"] {
  color-scheme: light;
  --radius-chip: 2px;
  --radius-control: 2px;
  --radius-block: 2px;
  --radius-card: 2px;
  --radius-composer: 2px;

${cssVars(themes.industry, focus.colorIndustry ?? focus.colorLight, focus)}
}

/* ---- codex ---- */
[data-theme="codex"] {
  color-scheme: dark;
  --radius-chip: 6px;
  --radius-control: 10px;
  --radius-block: 14px;
  --radius-card: 14px;
  --radius-composer: 20px;

${cssVars(themes.codex, focus.colorCodex ?? focus.colorDark, focus)}
}

/* ---- grid ---- */
[data-theme="grid"] {
  color-scheme: light;
  --radius-chip: 4px;
  --radius-control: 4px;
  --radius-block: 6px;
  --radius-card: 6px;
  --radius-composer: 8px;

${cssVars(themes.grid, focus.colorGrid ?? focus.colorLight, focus)}
}

/* ---- compact density ---- */
[data-density="compact"] {
  --col-head-height: ${densities.compact.colHead};
  --col-foot-height: ${densities.compact.colFoot};
  --sidebar-item-height: ${densities.compact.sidebarItem};
  --composer-min-height: ${densities.compact.composerMin};
  --gap-block: ${densities.compact.gapBlock};
  --gap-tight: ${densities.compact.gapTight};
  --ui-font-size: ${densities.compact.body};
  --code-font-size: ${densities.compact.code};
  --font-size-body: ${densities.compact.body};
  --font-size-meta: ${densities.compact.meta};
  --font-size-prose: ${densities.compact.prose};
}

/* ---- conversation prose size (after compact: explicit setting wins,
   md included so compact density cannot silently override the default) ---- */
[data-prose-size="sm"] {
  --font-size-prose: ${proseSizes.sm};
}
[data-prose-size="md"] {
  --font-size-prose: ${proseSizes.md};
}
[data-prose-size="lg"] {
  --font-size-prose: ${proseSizes.lg};
}
`;

    writeFileSync(outFile, out, "utf8");
    console.log(`[tokens] wrote ${outFile}`);
  });
}

main();

