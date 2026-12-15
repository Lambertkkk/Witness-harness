/**
 * Minimal syntax highlighter for fenced code blocks.
 *
 * Deliberately small: five tones (keyword / string / number / comment /
 * function-or-type) mapped to `--code-*` tokens, everything else plain.
 * It is a scanner, not a parser — no nesting, no interpolation handling —
 * which is exactly the fidelity a chat transcript needs, at zero bundle
 * cost (no prism/highlight.js dependency).
 */

export type HighlightKind = "plain" | "keyword" | "string" | "number" | "comment" | "fn";

export interface HighlightSegment {
  text: string;
  kind: HighlightKind;
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "await", "async", "new",
  "class", "extends", "import", "from", "export", "default", "throw",
  "try", "catch", "finally", "if", "else", "for", "while", "do", "switch",
  "case", "break", "continue", "typeof", "instanceof", "in", "of", "this",
  "super", "yield", "delete", "void", "static",
  // shell / python overlap
  "then", "fi", "elif", "echo",
]);

const LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity", "None", "True", "False"]);

const HASH_COMMENT_LANGS = new Set(["py", "python", "sh", "bash", "zsh", "yml", "yaml", "toml", "rb", "ruby"]);

// Sticky (`y`): exec at lastIndex instead of exec(slice(i)). The slice
// copied the rest of the block per token — O(n²) on large fenced
// blocks, which froze the renderer while a switched session's
// history mounted.
const NUMBER_RE = /(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/y;
const IDENT_RE = /[A-Za-z_$][A-Za-z0-9_$]*/y;

/** True when the `//` at `i` is preceded by `<scheme>:` (a URL, not a comment). */
function precededByScheme(src: string, i: number): boolean {
  let j = i - 1;
  if (src[j] !== ":") return false;
  j--;
  const end = j;
  while (j >= 0 && /[A-Za-z0-9+.-]/.test(src[j]!)) j--;
  // Scheme spans j+1..end and must start with a letter.
  return end > j && /[A-Za-z]/.test(src[j + 1] ?? "");
}

export function highlightCode(code: string, lang = ""): HighlightSegment[][] {
  const src = code.replace(/\n$/, "");
  const flat: HighlightSegment[] = [];
  const push = (text: string, kind: HighlightKind) => {
    if (!text) return;
    const last = flat[flat.length - 1];
    if (last && last.kind === kind) last.text += text;
    else flat.push({ text, kind });
  };

  const hashComments = HASH_COMMENT_LANGS.has(lang.toLowerCase());
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    // Block comment (may span lines). Not in #-comment languages:
    // in shell/python a "/*" is a glob, not a comment opener.
    if (!hashComments && src.startsWith("/*", i)) {
      const end = src.indexOf("*/", i + 2);
      // Unclosed "/*" in a pasted fragment: color only to end of
      // line instead of washing out the rest of the block.
      const stop =
        end === -1
          ? (() => {
              const nl = src.indexOf("\n", i);
              return nl === -1 ? src.length : nl;
            })()
          : end + 2;
      push(src.slice(i, stop), "comment");
      i = stop;
      continue;
    }

    // Line comments. A "//" immediately after a scheme ("https://")
    // is an unquoted URL, not a comment opener.
    const isSlashSlash = src.startsWith("//", i);
    const afterScheme = isSlashSlash && precededByScheme(src, i);
    if ((isSlashSlash && !afterScheme) || (hashComments && ch === "#")) {
      const nl = src.indexOf("\n", i);
      const stop = nl === -1 ? src.length : nl;
      push(src.slice(i, stop), "comment");
      i = stop;
      continue;
    }

    // Strings: single/double quotes stop at newline; backticks may span.
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      let j = i + 1;
      while (j < src.length) {
        const c = src[j];
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === quote) {
          j++;
          break;
        }
        if (c === "\n" && quote !== "`") break;
        j++;
      }
      push(src.slice(i, j), "string");
      i = j;
      continue;
    }

    // Numbers.
    if (ch >= "0" && ch <= "9") {
      NUMBER_RE.lastIndex = i;
      const m = NUMBER_RE.exec(src);
      if (m) {
        push(m[0], "number");
        i += m[0].length;
        continue;
      }
    }

    // Identifiers: keyword / literal / function-call-or-type / plain.
    if (/[A-Za-z_$]/.test(ch)) {
      IDENT_RE.lastIndex = i;
      const m = IDENT_RE.exec(src);
      if (m) {
        const word = m[0];
        let kind: HighlightKind = "plain";
        if (KEYWORDS.has(word)) kind = "keyword";
        else if (LITERALS.has(word)) kind = "number";
        else if (/^[A-Z]/.test(word)) kind = "fn";
        else {
          let j = i + word.length;
          while (src[j] === " " || src[j] === "\t") j++;
          if (src[j] === "(") kind = "fn";
        }
        push(word, kind);
        i += word.length;
        continue;
      }
    }

    push(ch, "plain");
    i++;
  }

  // Split flat segments into lines at newlines.
  const lines: HighlightSegment[][] = [];
  let current: HighlightSegment[] = [];
  for (const seg of flat) {
    const parts = seg.text.split("\n");
    parts.forEach((part, idx) => {
      if (idx > 0) {
        lines.push(current);
        current = [];
      }
      if (part) current.push({ text: part, kind: seg.kind });
    });
  }
  lines.push(current);
  return lines;
}
