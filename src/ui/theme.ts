/**
 * Swiss Typographic Minimalism theme tokens (ADR 0018).
 *
 * TrueColor (24-bit) only — never rely on the 16 ANSI colors, because
 * PowerShell / Windows Terminal maps those to whatever the user's scheme says.
 * Everything degrades to plain text when NO_COLOR is set or the stream is not
 * a TTY, so `--json` / `--print` and piped output stay clean.
 */

/** Set once at startup: NO_COLOR, FORCE_COLOR, or TTY detection. */
let colorEnabled = true;

export function setColorEnabled(on: boolean): void {
  colorEnabled = on;
}
export function isColorEnabled(): boolean {
  return colorEnabled;
}

const esc = (code: string) => `\x1b[${code}m`;

/** 24-bit foreground. */
export function fg(hex: string): (s: string) => string {
  const { r, g, b } = parseHex(hex);
  return (s: string) =>
    colorEnabled ? `${esc(`38;2;${r};${g};${b}`)}${s}${esc("39")}` : s;
}

/** 24-bit background. */
export function bg(hex: string): (s: string) => string {
  const { r, g, b } = parseHex(hex);
  return (s: string) =>
    colorEnabled ? `${esc(`48;2;${r};${g};${b}`)}${s}${esc("49")}` : s;
}

function parseHex(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

// ---------- Style primitives (no color dependence) ----------
export const bold = (s: string): string =>
  colorEnabled ? `\x1b[1m${s}\x1b[22m` : s;
export const dim = (s: string): string =>
  colorEnabled ? `\x1b[2m${s}\x1b[22m` : s;
export const italic = (s: string): string =>
  colorEnabled ? `\x1b[3m${s}\x1b[23m` : s;
export const underline = (s: string): string =>
  colorEnabled ? `\x1b[4m${s}\x1b[24m` : s;
export const inverse = (s: string): string =>
  colorEnabled ? `\x1b[7m${s}\x1b[27m` : s;

// ---------- Palette (Zinc / Slate, per the design spec) ----------
export const T = {
  primary: fg("#E4E4E7"), // Zinc 200 — main text
  secondary: fg("#A1A1AA"), // Zinc 400 — tool args / code
  muted: fg("#52525B"), // Zinc 600 — thinking / timing / shortcuts
  gutter: fg("#27272A"), // Zinc 800 — rails and hairlines
  accent: fg("#38BDF8"), // Sky 400 — focus / brand
  accentAlt: fg("#A78BFA"), // Violet 400 — alternative accent
  success: fg("#4ADE80"), // soft green — diff add / done dot
  danger: fg("#F87171"), // soft red — diff del / error dot
  warning: fg("#FBBF24"), // Amber 400 — HITL confirmation
  codeBg: bg("#18181B"), // Zinc 900 — completion popup
  addBg: bg("#052E16"), // very dark green — diff added line
  delBg: bg("#450A0A"), // very dark red — diff removed line
} as const;

// ---------- Geometry (the ONLY glyphs allowed) ----------
export const G = {
  dot: "●",
  dotOff: "○",
  hairline: "─",
  gutter: "│",
  thoughtRail: "┆",
  confirmRail: "┃",
  caret: "›",
  mid: "·",
} as const;

/** Breathing frame for a running tool. Pure brightness, no emoji. */
export const SPIN = ["○", "◔", "◑", "◕", "●", "◕", "◑", "◔"] as const;

/** Left margin: every line starts with 2 columns of breathing room. */
export const MARGIN = "  ";

/** Is this a CJK / fullwidth / emoji code point (occupies 2 columns)? */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    // Misc symbols + dingbats: ⚠ ✅ ⚡ ✂ etc. Many of these are rendered
    // double-width by common terminal fonts (ADR 0027). Treating them as 1
    // column shifted the cursor by one and broke wrap accounting.
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x1f000 && cp <= 0x1f2ff)
  );
}

const ANSI_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -\/]*[@-~]/g;

/**
 * ADR 0046: iterate GRAPHEME CLUSTERS, not code points. ZWJ families, skin
 * tones, flags and combining marks used to count as 4–11 columns when the
 * terminal renders them as 2, corrupting paint.ts's aboveRows calculation.
 */
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function width(s: string): number {
  let w = 0;
  for (const { segment } of graphemes.segment(s.replace(ANSI_RE, ""))) {
    const cp = segment.codePointAt(0) ?? 0;
    if (cp < 32) continue;
    // Combining marks / variation selectors / ZWJ inside a cluster add 0.
    if (/^\p{Mn}|\p{Me}|\p{Cf}/u.test(segment) && segment.length > 1) continue;
    w += isWide(cp) ? 2 : 1;
  }
  return w;
}

/** Split into grapheme clusters (ANSI codes stay attached as zero-width). */
export function graphemeSplit(s: string): string[] {
  return [...graphemes.segment(s)].map((g) => g.segment);
}

/** Trim to a column budget, appending an ellipsis. ANSI is stripped first. */
export function clip(s: string, maxCols: number): string {
  const plain = s.replace(ANSI_RE, "");
  if (width(plain) <= maxCols) return s;
  let out = "";
  let w = 0;
  for (const ch of plain) {
    const cw = isWide(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (w + cw > maxCols - 1) break;
    out += ch;
    w += cw;
  }
  return out + "…";
}

/** Pad to a column budget. Never truncates, never adds trailing spaces beyond it. */
export function pad(s: string, maxCols: number): string {
  const cur = width(s);
  return cur >= maxCols ? s : s + " ".repeat(maxCols - cur);
}
