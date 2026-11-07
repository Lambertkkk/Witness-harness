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
        // Close: render with rounded frame
        const w = Math.min(
          68,
          Math.max(...codeBuf.map((c) => c.length), 20) + 4,
        );
        const lang = codeLang ? `─ ${codeLang} ` : "─";
        out.push(
          pc.dim(
            "╭" + lang + "─".repeat(Math.max(0, w - lang.length - 1)) + "╮",
          ),
        );
        for (const cl of codeBuf) {
          out.push(pc.dim("│ ") + pc.cyan(cl.padEnd(w - 2)) + pc.dim(" │"));
        }
        out.push(pc.dim("╰" + "─".repeat(w) + "╯"));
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
  if (inCodeBlock && codeBuf.length) {
    const w = Math.min(68, Math.max(...codeBuf.map((c) => c.length), 20) + 4);
    const lang = codeLang ? `─ ${codeLang} ` : "─";
    out.push(
      pc.dim("╭" + lang + "─".repeat(Math.max(0, w - lang.length - 1)) + "╮"),
    );
    for (const cl of codeBuf)
      out.push(pc.dim("│ ") + pc.cyan(cl.padEnd(w - 2)) + pc.dim(" │"));
    out.push(pc.dim("╰" + "─".repeat(w) + "╯"));
  }

  return out.join("\n");
}
