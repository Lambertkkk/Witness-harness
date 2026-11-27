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

export type MarkdownRenderOptions = {
  cols?: number;
  streaming?: boolean;
};

const DEFAULT_FRAME = 68;

/**
 * ADR 0018: code blocks use a LEFT RAIL, never a closed box.
 * A closed frame would break Windows Terminal's drag-select (the right border
 * gets copied along with the code), so the right side stays fully open and no
 * trailing spaces are emitted.
 */
function renderCodeFrame(
  codeBuf: string[],
  codeLang: string,
  cols?: number,
): string[] {
  const inner = cols ? Math.max(40, cols - 6) : DEFAULT_FRAME;
  const rail = pc.dim("│ ");
  const out: string[] = [];
  if (codeLang) out.push(pc.dim("┆ " + codeLang));
  for (const cl of codeBuf) {
    // Clip only when line exceeds width; do NOT pad — trailing spaces pollute copy/paste.
    out.push(rail + (displayWidth(cl) > inner ? clipToWidth(cl, inner) : cl));
  }
  return out;
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((c) => c.trim());
}

function isTableDelimiter(cells: string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?[-: ]+:?$/.test(c));
}

/**
 * Render a complete markdown table with dynamic column width calculation
 * and exact vertical border alignment.
 */
function renderTableBlock(lines: string[]): string[] {
  if (!lines.length) return [];
  const rows = lines.map(splitTableCells);
  if (!rows.length) return [];

  const header = rows[0]!;
  let bodyStartIndex = 1;
  if (rows.length > 1 && isTableDelimiter(rows[1]!)) {
    bodyStartIndex = 2;
  }

  const dataRows = rows.slice(bodyStartIndex);
  const numCols = Math.max(header.length, ...dataRows.map((r) => r.length));

  // Compute maximum display width for each column across header and data rows
  const colWidths: number[] = new Array(numCols).fill(0);
  for (let i = 0; i < numCols; i++) {
    colWidths[i] = Math.max(colWidths[i]!, displayWidth(header[i] ?? ""));
    for (const r of dataRows) {
      colWidths[i] = Math.max(colWidths[i]!, displayWidth(r[i] ?? ""));
    }
    colWidths[i] = Math.max(3, colWidths[i]!); // min column width
  }

  const out: string[] = [];

  // 1. Header row: only non-final columns are padded to avoid trailing whitespace (ADR 0018)
  const headerCells = colWidths.map((w, i) => {
    const formatted = pc.bold(pc.cyan(renderInline(header[i] ?? "")));
    return i === colWidths.length - 1 ? formatted : padToWidth(formatted, w);
  });
  out.push(("  " + headerCells.join(pc.dim(" │ "))).trimEnd());

  // 2. Delimiter row
  const sepParts = colWidths.map((w) => pc.dim("─".repeat(w)));
  out.push(("  " + sepParts.join(pc.dim("─┼─"))).trimEnd());

  // 3. Data rows: only non-final columns are padded
  for (const row of dataRows) {
    const cells = colWidths.map((w, i) => {
      const formatted = renderInline(row[i] ?? "");
      return i === colWidths.length - 1 ? formatted : padToWidth(formatted, w);
    });
    out.push(("  " + cells.join(pc.dim(" │ "))).trimEnd());
  }

  return out;
}

export function renderMarkdown(
  text: string,
  options?: MarkdownRenderOptions,
): string {
  const cols = options?.cols;
  const streaming = options?.streaming ?? false;
  const lines = text.split("\n");
  const out: string[] = [];
  let inCodeBlock = false;
  let codeBuf: string[] = [];
  let codeLang = "";
  let tableBuf: string[] = [];

  const flushTable = (): void => {
    if (!tableBuf.length) return;
    if (streaming) {
      // In streaming mode: output rows directly with basic delimiter skipping to avoid jitter
      for (const line of tableBuf) {
        const cells = splitTableCells(line);
        if (isTableDelimiter(cells)) continue;
        out.push(
          ("  " + cells.map((c) => pc.cyan(renderInline(c))).join(pc.dim(" │ "))).trimEnd(),
        );
      }
    } else {
      out.push(...renderTableBlock(tableBuf));
    }
    tableBuf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    // --- Code block (pi-open-tui style: rounded frame) ---
    const fence = line.trimStart().match(/^```(\w*)/);
    if (fence) {
      flushTable();
      if (inCodeBlock) {
        out.push(...renderCodeFrame(codeBuf, codeLang, cols));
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

    // --- Table lines ---
    if (line.trimStart().startsWith("|") && line.includes("|")) {
      tableBuf.push(line);
      continue;
    } else {
      flushTable();
    }

    // --- Headers ---
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) {
      const level = h[1]!.length;
      const t = renderInline(h[2]!);
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      out.push(level <= 2 ? pc.bold(pc.cyan(t)) : pc.bold(t));
      continue;
    }

    // --- Horizontal rule ---
    if (/^---+$/.test(line.trim())) {
      const hrWidth = cols ? Math.min(56, Math.max(20, cols - 6)) : 56;
      out.push(pc.dim("─".repeat(hrWidth)));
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

    // --- Regular text (Hermes-style: strip verbose markdown wrappers) ---
    if (line.trim() === "") out.push("");
    else out.push(renderInline(line));
  }

  // Flush remaining buffers at end of document
  flushTable();
  if (inCodeBlock && codeBuf.length) {
    out.push(...renderCodeFrame(codeBuf, codeLang, cols));
  }

  return out.join("\n");
}
