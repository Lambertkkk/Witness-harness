/**
 * Lightweight markdown → ANSI renderer for terminal output.
 * Inspired by Hermes (strip verbose wrappers) + pi-open-tui (clean code frames).
 */
import pc from "picocolors";

function renderInline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, (_, s) => pc.bold(s))
    .replace(/\*([^*]+)\*/g, (_, s) => s) // strip italics (Hermes-style)
    .replace(/`([^`]+)`/g, (_, s) => pc.bgBlack(pc.white(" " + s + " ")))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, (_, s) => pc.underline(s))
    .replace(/~~([^~]+)~~/g, (_, s) => `\x1b[9m${s}\x1b[29m`);
}

const ANSI = /\x1b\[[0-9;]*m/g;

/** Terminal display width: CJK / fullwidth / emoji count as 2 columns. */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s.replace(ANSI, "")) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 32) continue;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff);
    w += wide ? 2 : 1;
  }
  return w;
}

/** Truncate to a display width, appending … when cut. ANSI-aware (strips color). */
function clipToWidth(s: string, width: number): string {
  if (displayWidth(s) <= width) return s;
  let out = "";
  let w = 0;
  for (const ch of s.replace(ANSI, "")) {
    const cw = displayWidth(ch);
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return out + "…";
}

/** Pad a (possibly wide-char) string to a display width. Never truncates. */
function padToWidth(s: string, width: number): string {
  const pad = width - displayWidth(s);
  return pad > 0 ? s + " ".repeat(pad) : s;
}

const MAX_FRAME = 68;

function renderCodeFrame(codeBuf: string[], codeLang: string): string[] {
  // Width from DISPLAY width (CJK double) not .length, and clamp the longest
  // line into the frame instead of letting padEnd spill past the border.
  const widest = codeBuf.reduce((m, c) => Math.max(m, displayWidth(c)), 0);
  const w = Math.min(MAX_FRAME, Math.max(widest, 20) + 4);
  // Data rows are "│ " + inner + " │" => 2 + inner + 2 columns. To make every
  // row exactly w wide, inner must be w - 4 (top/bottom use w - 2 dashes).
  const inner = w - 4;
  const lang = codeLang ? `─ ${codeLang} ` : "─";
  // Total display width must equal w: ╭ + [dashes + lang] + ╮, and the lang
  // part may itself contain wide chars — so compute the dash count from
  // DISPLAY width, not string length.
  const headDashes = Math.max(0, w - 2 - displayWidth(lang));
  const out = [pc.dim("╭" + lang + "─".repeat(headDashes) + "╮")];
  for (const cl of codeBuf) {
    out.push(
      pc.dim("│ ") +
        pc.cyan(padToWidth(clipToWidth(cl, inner), inner)) +
        pc.dim(" │"),
    );
  }
  out.push(pc.dim("╰" + "─".repeat(w - 2) + "╯"));
  return out;
}

export function renderMarkdown(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inCodeBlock = false;
  let codeBuf: string[] = [];
  let codeLang = "";

  for (const line of lines) {
    // --- Code block (pi-open-tui style: rounded frame) ---
    const fence = line.trimStart().match(/^```(\w*)/);
    if (fence) {
      if (inCodeBlock) {
        out.push(...renderCodeFrame(codeBuf, codeLang));
        codeBuf = [];
        codeLang = "";
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
        codeLang = fence[1] ?? "";
      }
      continue;
    }
    if (inCodeBlock) {
      codeBuf.push(line);
      continue;
    }

    // --- Headers ---
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) {
      const level = h[1]!.length;
      const t = h[2]!;
      out.push(level <= 2 ? pc.bold(pc.cyan(`\n${t}`)) : pc.bold(`\n${t}`));
      continue;
    }

    // --- Horizontal rule ---
    if (/^---+$/.test(line.trim())) {
      out.push(pc.dim("─".repeat(56)));
      continue;
    }

    // --- Blockquote ---
    if (line.trimStart().startsWith(">")) {
      out.push(pc.dim("▌ ") + pc.dim(renderInline(line.replace(/^>\s*/, ""))));
      continue;
    }

    // --- Unordered list ---
    const li = line.match(/^(\s*)([-*+])\s+(.*)/);
    if (li) {
      out.push(`${li[1]}  ${pc.cyan("•")} ${renderInline(li[3]!)}`);
      continue;
    }

    // --- Ordered list ---
    const ol = line.match(/^(\s*)(\d+)[.)]\s+(.*)/);
    if (ol) {
      out.push(`${ol[1]}  ${pc.yellow(ol[2]! + ".")} ${renderInline(ol[3]!)}`);
      continue;
    }

    // --- Table ---
    if (line.trimStart().startsWith("|") && line.includes("|")) {
      const cells = line
        .split("|")
        .map((c) => c.trim())
        .filter((c) => c);
      if (cells.every((c) => /^[-: ]+$/.test(c))) continue;
      out.push(
        "  " + cells.map((c) => pc.cyan(renderInline(c))).join(pc.dim(" │ ")),
      );
      continue;
    }

    // --- Regular text (Hermes-style: strip verbose markdown wrappers) ---
    if (line.trim() === "") out.push("");
    else out.push(renderInline(line));
  }

  // Flush unclosed code block
  if (inCodeBlock && codeBuf.length)
    out.push(...renderCodeFrame(codeBuf, codeLang));

  return out.join("\n");
}
