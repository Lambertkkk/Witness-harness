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

// Models routinely emit "###标题" without the space (and stray
// closing hashes); accept both instead of leaking the markers.
const HEADING_RE = /^\s{0,3}(#{1,6})\s*(.*\S.*)$/;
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
        text: heading[2].trim().replace(/\s+#+\s*$/, ""),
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

    // Loose table: models often emit header + rows with no separator
    // row at all. Accept when the first line looks table-like (starts
    // with "|" or has >= 2 cells) and following pipe-lines match its
    // cell count; require >= 2 body rows unless the header is
    // explicitly pipe-led, so stray "|" in prose stays prose.
    if (line.includes("|")) {
      const headers = splitTableRow(line);
      if (headers.length >= 2) {
        const rawRows: string[][] = [];
        let j = i + 1;
        while (j < lines.length && lines[j].includes("|") && lines[j].trim() !== "") {
          const cells = splitTableRow(lines[j]);
          if (cells.length !== headers.length) break;
          rawRows.push(cells);
          j++;
        }
        if (rawRows.length >= 2 || (line.trim().startsWith("|") && rawRows.length >= 1)) {
          flushText();
          blocks.push({
            kind: "table",
            headers,
            rows: rawRows,
            aligns: headers.map(() => "left" as const),
          });
          i = j - 1;
          continue;
        }
      }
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

const LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/y;

/** Inline spans for a text block: `code`, **bold**, *italic*, ~~strike~~, [links](https://…). */
export interface InlineSpan {
  kind: "text" | "code" | "bold" | "italic" | "strike" | "link";
  value: string;
  href?: string;
}

/**
 * Scanner-based inline parser, deliberately tolerant of sloppy model
 * markdown (the failure mode that motivated it: raw `**` and `###`
 * leaking into the transcript):
 *  - closed **bold** may span single newlines inside a paragraph;
 *  - an UNCLOSED `**` at a boundary (start, or after whitespace) bolds
 *    the rest of the block instead of leaking the asterisks — during
 *    streaming the closing marker simply hasn't arrived yet, and it
 *    also covers models that forget to close a lead-in bold;
 *  - empty `****` markers are dropped entirely;
 *  - a stray `**` mid-word (e.g. multiplication) stays literal.
 */
export function parseInline(text: string): InlineSpan[] {
  const out: InlineSpan[] = [];
  let buf = "";
  const flushText = () => {
    if (buf) {
      out.push({ kind: "text", value: buf });
      buf = "";
    }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;

    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1 && !text.slice(i + 1, end).includes("\n")) {
        flushText();
        out.push({ kind: "code", value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (ch === "[") {
      // Sticky exec at i instead of exec(slice(i)): the slice copied
      // the remaining paragraph per `[` (O(n²) on long tool/markdown
      // text rendered during a session switch).
      LINK_RE.lastIndex = i;
      const m = LINK_RE.exec(text);
      if (m) {
        flushText();
        out.push({ kind: "link", value: m[1] ?? "", href: m[2] ?? "" });
        i += m[0].length;
        continue;
      }
    }

    if (ch === "*" && text[i + 1] === "*") {
      // Empty bold markers (****) are model noise — drop them.
      if (text[i + 2] === "*" && text[i + 3] === "*") {
        i += 4;
        continue;
      }
      const start = i + 2;
      const close = text.indexOf("**", start);
      if (close > start && text.slice(start, close).trim() !== "") {
        flushText();
        out.push({ kind: "bold", value: text.slice(start, close) });
        i = close + 2;
        continue;
      }
      const atBoundary = i === 0 || /\s/.test(text[i - 1] ?? "");
      if (
        close === -1 &&
        atBoundary &&
        start < text.length &&
        !/\s/.test(text[start] ?? "")
      ) {
        flushText();
        out.push({ kind: "bold", value: text.slice(start) });
        i = text.length;
        continue;
      }
      buf += "**";
      i += 2;
      continue;
    }

    if (ch === "*") {
      const close = text.indexOf("*", i + 1);
      if (close > i + 1 && !text.slice(i + 1, close).includes("\n")) {
        flushText();
        out.push({ kind: "italic", value: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }

    if (ch === "~" && text[i + 1] === "~") {
      const close = text.indexOf("~~", i + 2);
      if (close > i + 2) {
        flushText();
        out.push({ kind: "strike", value: text.slice(i + 2, close) });
        i = close + 2;
        continue;
      }
    }

    buf += ch;
    i++;
  }
  flushText();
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
