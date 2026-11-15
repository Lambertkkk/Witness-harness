/**
 * Swiss-minimal renderer (ADR 0018).
 *
 * Layout rules enforced here:
 *  - Left margin of 2 columns on every line.
 *  - No closed boxes: blocks are delimited by a single left rail + whitespace.
 *  - Trailing spaces are NEVER emitted, so Windows Terminal's drag-select
 *    copies clean code with no pollution.
 *  - Only these glyphs: ● ○ · › │ ┆ ┃ ─ and the spinner ring.
 */
import {
  T,
  G,
  MARGIN,
  SPIN,
  bold,
  dim,
  italic,
  width,
  clip,
  pad,
} from "./theme.js";
import type { DiffLine, ToolRun, ViewState } from "./state.js";

/** Column budget for content after the 2-col margin + rail. */
function budget(rail: number): number {
  const cols = (process.stdout.columns ?? 100) - 2 - rail;
  return Math.max(20, cols);
}

// ---------- A. Header ----------

export function renderHeader(v: ViewState, cols: number): string[] {
  const left = [
    bold(T.primary("HARNESS")),
    T.secondary(v.model || "—"),
    T.muted(v.branch || ""),
  ]
    .filter(Boolean)
    .join(T.muted(` ${G.mid} `));

  const pct = v.contextWindow
    ? Math.round((v.tokens / v.contextWindow) * 100)
    : 0;
  const right = T.muted(
    `${fmtTokens(v.tokens)} / ${fmtTokens(v.contextWindow)} (${pct}%)`,
  );

  const gap = Math.max(1, cols - 2 - width(left) - width(right));
  // Trailing spaces are avoided by padding the LEFT side, not the right.
  const line = MARGIN + left + " ".repeat(gap) + right;
  const rule = MARGIN + T.gutter(G.hairline.repeat(Math.max(0, cols - 2)));
  return [line, rule];
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1)}m`.replace(".0m", "m");
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`.replace(".0k", "k");
  return String(n);
}

// ---------- B. Stream ----------

export function renderUserInput(prompt: string): string[] {
  const first = `${MARGIN}${T.accent(G.caret)} ${bold(T.primary(prompt))}`;
  return [first, ""];
}

export function renderThinking(v: ViewState, tick: number): string[] {
  const t = v.thinking;
  if (!t) return [];
  const rail = MARGIN + T.muted(G.thoughtRail) + " ";

  // Collapsed -> a single quiet line.
  if (t.collapsed && !v.expanded) {
    const secs = ((t.durationMs ?? 0) / 1000).toFixed(1);
    return [rail + T.muted(`thought for ${secs}s`), ""];
  }

  const spin = T.muted(SPIN[tick % SPIN.length]!);
  const head = rail + spin + T.muted(" thinking");
  if (!t.text.trim()) return [head, ""];

  const b = budget(4);
  const lines = wrap(italic(T.muted(t.text)), b);
  const out = [head];
  for (const l of lines) out.push(rail + l);
  out.push("");
  return out;
}

export function renderTools(v: ViewState, tick: number): string[] {
  const out: string[] = [];
  for (const tool of v.tools) out.push(...renderTool(tool, v.expanded, tick));
  return out;
}

function renderTool(tool: ToolRun, expanded: boolean, tick: number): string[] {
  const dot =
    tool.status === "running"
      ? T.accent(SPIN[tick % SPIN.length]!)
      : tool.status === "ok"
        ? T.success(G.dot)
        : T.danger(G.dot);

  const name = bold(T.primary(tool.name));
  const target = T.secondary(clip(tool.target, budget(30) - 6));

  // Right-aligned metadata: +12 -4 or elapsed.
  const meta = toolMeta(tool);
  const leftWidth = 2 + 3 + width(name) + 1 + width(target);
  const gap = Math.max(
    1,
    (process.stdout.columns ?? 100) - leftWidth - width(meta) - 1,
  );
  const head = `${MARGIN}${dot} ${name}  ${target}${" ".repeat(gap)}${T.muted(meta)}`;

  const out = [head];

  // Body: only when expanded, or when it carries a diff worth showing.
  const showBody =
    tool.body && tool.body.length && (expanded || tool.status !== "running");
  if (showBody) {
    const rail = MARGIN + T.gutter(G.gutter) + " ";
    if (isDiff(tool.body!)) {
      for (const dl of tool.body as DiffLine[])
        out.push(rail + renderDiffLine(dl));
    } else {
      for (const l of tool.body as string[]) out.push(rail + T.secondary(l));
    }
  }
  out.push("");
  return out;
}

function toolMeta(tool: ToolRun): string {
  if (tool.status === "running") return "";
  if (tool.added !== undefined || tool.removed !== undefined) {
    const parts: string[] = [];
    if (tool.added) parts.push(T.success(`+${tool.added}`));
    if (tool.removed) parts.push(T.danger(`-${tool.removed}`));
    if (parts.length) return parts.join(" ");
  }
  const ms = (tool.endedAt ?? Date.now()) - tool.startedAt;
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function isDiff(body: DiffLine[] | string[]): boolean {
  return body.length > 0 && typeof body[0] === "object" && "kind" in body[0]!;
}

/** Inline diff line: dim line number, then -/+ with a very dark background. */
function renderDiffLine(d: DiffLine): string {
  const no =
    d.lineNo !== undefined ? T.muted(String(d.lineNo).padStart(4)) : "    ";
  if (d.kind === "add") return `${no} ${T.success(T.addBg(`+ ${d.text}`))}`;
  if (d.kind === "del") return `${no} ${T.danger(T.delBg(`- ${d.text}`))}`;
  return `${no} ${T.secondary(`  ${d.text}`)}`;
}

// ---------- HITL confirmation ----------

export function renderConfirm(c: NonNullable<ViewState["confirm"]>): string[] {
  const rail = MARGIN + T.warning(G.confirmRail) + " ";
  const opts = [
    { key: "[y]", label: "yes" },
    { key: "[n]", label: "no" },
    { key: "[a]", label: "always" },
  ];
  const rendered = opts
    .map((o, i) => {
      const text = `${o.key} ${o.label}`;
      return i === c.selected
        ? T.warning(bold(`›${text}`))
        : T.muted(`${G.caret}${text}`).replace(G.caret, " ");
    })
    .join("   ");

  return [
    rail + T.warning(bold("confirm")) + "  " + T.secondary(c.summary),
    rail + T.warning("allow execution?") + "   " + rendered,
    "",
  ];
}

// ---------- C. Composer ----------

export function renderComposer(expanded: boolean, cols: number): string[] {
  const rule = MARGIN + T.gutter(G.hairline.repeat(Math.max(0, cols - 2)));
  const prompt = `${MARGIN}${T.accent(G.caret)} `;
  // No right rail: the input line stays open for native text selection.
  return [rule, prompt];
}

/** Completion popup drawn above the composer (no border, dark block only). */
export function renderCompletions(
  items: { label: string; hint?: string }[],
  selected: number,
  cols: number,
): string[] {
  if (!items.length) return [];
  const out: string[] = [];
  for (const [i, it] of items.entries()) {
    const mark = i === selected ? T.accent(G.caret) : " ";
    const label =
      i === selected ? bold(T.primary(it.label)) : T.secondary(it.label);
    const hint = it.hint ? T.muted(` ${it.hint}`) : "";
    const body = `${MARGIN}  ${mark} ${label}${hint}`;
    // Dark block behind the selected row, padded to full width minus margin.
    out.push(
      i === selected
        ? T.codeBg(pad(body, Math.max(width(body), cols - 1)))
        : body,
    );
  }
  return out;
}

// ---------- D. Micro footer ----------

export function renderFooter(mode: string): string {
  const parts = [
    `${mode} (shift+tab)`,
    "enter send",
    "ctrl+o expand",
    "esc interrupt",
  ];
  return MARGIN + T.muted(parts.join(` ${G.mid} `));
}

// ---------- helpers ----------

/** Wrap ANSI text by visible width, preserving escape sequences. */
export function wrap(s: string, maxCols: number): string[] {
  if (maxCols <= 0) return [s];
  const out: string[] = [];
  let cur = "";
  let w = 0;
  // Walk visible characters but keep any escape sequence attached.
  const tokens = s.match(/\x1b\[[0-9;]*m|[\s\S]/gu) ?? [];
  for (const tok of tokens) {
    if (tok.startsWith("\x1b")) {
      cur += tok;
      continue;
    }
    if (tok === "\n") {
      out.push(cur);
      cur = "";
      w = 0;
      continue;
    }
    const cw = width(tok);
    if (w + cw > maxCols) {
      out.push(cur);
      cur = "";
      w = 0;
    }
    cur += tok;
    w += cw;
  }
  if (cur) out.push(cur);
  return out;
}
