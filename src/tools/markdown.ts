/**
 * Lightweight markdown → ANSI renderer for terminal output.
 * Handles the most common formatting without a full parser:
 * - **bold** → ANSI bold
 * - `inline code` → dimmed with background
 * - # headers → bold + color
 * - - / * lists → bullet prefix
 * - ```code blocks``` → dimmed
 * - > blockquotes → italic/dimmed
 * - | tables | → aligned columns
 */
import pc from 'picocolors';

function renderInline(text: string): string {
  return text
    // **bold** (two-pass to avoid nested issues)
    .replace(/\*\*([^*]+)\*\*/g, (_, s) => pc.bold(s))
    // *italic*
    .replace(/\*([^*]+)\*/g, (_, s) => pc.italic(s))
    // `inline code`
    .replace(/`([^`]+)`/g, (_, s) => pc.bgBlack(pc.white(` ${s} `)))
    // [link](url) → show text only
    .replace(/\[([^\]]+)\]\([^)]+\)/g, (_, s) => pc.underline(s))
    // ~~strikethrough~~
    .replace(/~~([^~]+)~~/g, (_, s) => `\x1b[9m${s}\x1b[29m`);
}

export function renderMarkdown(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let inCodeBlock = false;
  let codeBuf: string[] = [];

  for (const line of lines) {
    // --- Code block ---
    if (line.trimStart().startsWith('```')) {
      if (inCodeBlock) {
        // Close code block
        const code = codeBuf.join('\n');
        out.push(pc.dim('  ┌─ code ────────────────────────────────'));
        for (const cl of code.split('\n')) out.push(pc.dim('  │ ') + pc.cyan(cl));
        out.push(pc.dim('  └────────────────────────────────────────'));
        codeBuf = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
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
      const text = h[2]!;
      const prefix = level === 1 ? pc.bold(pc.magenta(`\n${text}`))
        : level === 2 ? pc.bold(pc.cyan(`\n${text}`))
        : level === 3 ? pc.bold(`\n${text}`)
        : pc.bold(pc.dim(`\n${text}`));
      out.push(prefix);
      continue;
    }

    // --- Horizontal rule ---
    if (/^---+$/.test(line.trim()) || /^===+$/.test(line.trim())) {
      out.push(pc.dim('─'.repeat(60)));
      continue;
    }

    // --- Blockquote ---
    if (line.trimStart().startsWith('>')) {
      const content = line.replace(/^>\s*/, '');
      out.push(pc.dim('▌ ') + pc.italic(renderInline(content)));
      continue;
    }

    // --- Unordered list ---
    const li = line.match(/^(\s*)([-*+])\s+(.*)/);
    if (li) {
      const indent = li[1]!;
      const marker = pc.cyan('•');
      out.push(`${indent}  ${marker} ${renderInline(li[3]!)}`);
      continue;
    }

    // --- Ordered list ---
    const ol = line.match(/^(\s*)(\d+)[.)]\s+(.*)/);
    if (ol) {
      const indent = ol[1]!;
      const num = pc.yellow(ol[2]! + '.');
      out.push(`${indent}  ${num} ${renderInline(ol[3]!)}`);
      continue;
    }

    // --- Table (simple) ---
    if (line.trimStart().startsWith('|') && line.includes('|')) {
      const cells = line.split('|').map((c) => c.trim()).filter((c) => c);
      if (cells.every((c) => /^[-: ]+$/.test(c))) continue; // separator row
      const rendered = cells.map((c) => pc.cyan(renderInline(c)));
      out.push('  ' + rendered.join(pc.dim(' │ ')));
      continue;
    }

    // --- Regular text ---
    if (line.trim() === '') {
      out.push('');
    } else {
      out.push(renderInline(line));
    }
  }

  // Flush unclosed code block
  if (inCodeBlock && codeBuf.length) {
    const code = codeBuf.join('\n');
    out.push(pc.dim('  ┌─ code ────────────────────────────────'));
    for (const cl of code.split('\n')) out.push(pc.dim('  │ ') + pc.cyan(cl));
    out.push(pc.dim('  └────────────────────────────────────────'));
  }

  return out.join('\n');
}
