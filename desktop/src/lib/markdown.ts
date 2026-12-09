import type { ContentBlock } from "../types/harness";/**
 * A deliberately small Markdown reader.
 *
 * It produces a block model (text / fenced code) that the renderer turns into
 * DOM. It does NOT inject HTML, so model output can never become markup.
 * Supported: fenced code blocks, paragraphs, and inline `code` / **bold**.
 */

interface RawBlock {
  kind: "text" | "code";
  lang?: string;
  content: string;
}

/** Headings are parsed as their own block so `##` never shows raw. */
export type MdBlock =
  | { kind: "text"; text: string }
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | {
      kind: "table";
      headers: string[];
      rows: string[][];
      aligns: Array<"left" | "center" | "right">;
    };

const TABLE_SEP_RE = /^\s*\|?[\s:|-]*-[\s:|-]*\|[\s:|-]*$/;

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim().replace(/\\\|/g, "|"));
}

function parseAlign(cell: string): "left" | "center" | "right" {
  const c = cell.trim();
  if (c.startsWith(":") && c.endsWith(":")) return "center";
  if (c.endsWith(":")) return "right";
  return "left";
}

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_RE = /^\s*[-*+]\s+(.*)$/;
const OL_RE = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;

export function parseMarkdown(src: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  const lines = src.split("\n");
  let textBuf: string[] = [];
  let inCode = false;
  let codeLang = "";
  let codeBuf: string[] = [];

  const flushText = () => {
    const text = textBuf.join("\n").trim();
    if (text) blocks.push({ kind: "text", text });
    textBuf = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*```(\S*)\s*$/.exec(line);

    if (fence) {
      if (inCode) {
        blocks.push({ kind: "code", lang: codeLang || "text", code: codeBuf.join("\n") });
        inCode = false;
        codeLang = "";
        codeBuf = [];
      } else {
        flushText();
        inCode = true;
        codeLang = fence[1] ?? "";
      }
      continue;
    }

    if (inCode) {
      codeBuf.push(line);
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      flushText();
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        text: heading[2].trim(),
      });
      continue;
    }

    const quote = QUOTE_RE.exec(line);
    if (quote) {
      flushText();
      const buf = [quote[1]];
      while (i + 1 < lines.length) {
        const next = QUOTE_RE.exec(lines[i + 1]);
        if (!next) break;
        buf.push(next[1]);
        i++;
      }
      blocks.push({ kind: "quote", text: buf.join("\n") });
      continue;
    }

    // GFM table: header row + separator row of dashes/colons/pipes.
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1]) &&
      lines[i + 1].includes("-")
    ) {
      flushText();
      const headers = splitTableRow(line);
      const aligns = splitTableRow(lines[i + 1]).map(parseAlign);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        const cells = splitTableRow(lines[i]);
        rows.push(headers.map((_, ci) => cells[ci] ?? ""));
        i++;
      }
      i--;
      blocks.push({ kind: "table", headers, rows, aligns });
      continue;
    }

    const ul = UL_RE.exec(line);
    const ol = OL_RE.exec(line);
    if (ul || ol) {
      flushText();
      const ordered = Boolean(ol);
      const items: string[] = [];
      let j = i;
      while (j < lines.length) {
        const m = ordered ? OL_RE.exec(lines[j]) : UL_RE.exec(lines[j]);
        if (!m) break;
        items.push(m[1]);
        j++;
      }
      i = j - 1;
      blocks.push({ kind: "list", ordered, items });
      continue;
    }

    textBuf.push(line);
  }

  // An unterminated fence still renders (streaming mid-block).
  if (inCode) {
    blocks.push({ kind: "code", lang: codeLang || "text", code: codeBuf.join("\n") });
  } else {
    flushText();
  }

  return blocks;
}

/** Inline spans for a text block: `code`, **bold**, and [links](https://…). */
export interface InlineSpan {
  kind: "text" | "code" | "bold" | "link";
  value: string;
  href?: string;
}

export function parseInline(text: string): InlineSpan[] {
  const out: InlineSpan[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ kind: "text", value: text.slice(last, m.index) });
    const token = m[0];
    if (token.startsWith("`")) {
      out.push({ kind: "code", value: token.slice(1, -1) });
    } else if (token.startsWith("[")) {
      out.push({ kind: "link", value: m[2] ?? "", href: m[3] ?? "" });
    } else {
      out.push({ kind: "bold", value: token.slice(2, -2) });
    }
    last = m.index + token.length;
  }
  if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
  return out;
}

/** Detect `path/to/file.ts` references so they become chips. */
export function findFileRefs(text: string): string[] {
  const re = /(?<![\w/])([\w.-]+(?:[/\\][\w.-]+)+\.[a-zA-Z0-9]{1,6})/g;
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) found.add(m[1]);
  return [...found];
}
