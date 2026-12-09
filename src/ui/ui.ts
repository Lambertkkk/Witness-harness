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
  graphemeSplit,
  clip,
  pad,
  isColorEnabled,
} from "./theme.js";
import type { DiffLine, ToolRun, ViewState } from "./state.js";

/** Column budget for content after the 2-col margin + rail. */
function budget(rail: number): number {
  const cols = (process.stdout.columns ?? 100) - 2 - rail;
  return Math.max(20, cols);
}

// ---------- A. Header ----------

export type WelcomeInfo = {
  model: string;
  provider: string;
  permissionMode: string;
  thinking: boolean;
  toolCount: number;
  cwd: string;
  sessionId: string;
  /** Loaded skills, newest first. */
  skills: string[];
  /** Connected MCP servers (name → tool count). */
  mcp: { name: string; tools: number }[];
  /** Recent sessions, newest first (id + relative age). */
  recent: { id: string; age: string }[];
  webMode: "builtin" | "tools" | "off";
};

/**
 * ADR 0019 — welcome screen.
 *
 * Answers three questions a blank prompt doesn't:
 *   1. What am I?          -> brand + model + permission mode
 *   2. What can I do?      -> capabilities actually loaded (tools/skills/mcp/web)
 *   3. Where do I stand?   -> cwd, session, recent history, key shortcuts
 *
 * Still Swiss-minimal: left rail `│`, no boxes, no emoji, no trailing spaces.
 */
export function renderWelcome(w: WelcomeInfo, cols: number): string[] {
  const out: string[] = [];
  const rule = (ch = G.hairline) =>
    out.push(MARGIN + T.gutter(ch.repeat(Math.max(0, cols - 2))));

  // --- 1. Brand line -------------------------------------------------------
  // Priority when space is tight: brand > model > permission > thinking.
  const seg = (s: string) => T.muted(s);
  const parts: string[] = [bold(T.primary("WITNESS"))];
  const add = (s: string) => {
    const candidate = parts.join(seg(`  ${G.mid}  `)) + seg(`  ${G.mid}  `) + s;
    if (width(candidate) <= cols - 2) parts.push(s);
  };
  add(T.secondary(w.model));
  add(T.muted(w.permissionMode));
  if (w.thinking) add(T.muted("thinking"));
  out.push(MARGIN + parts.join(seg(`  ${G.mid}  `)));
  rule();

  // --- 2. Compact capability inventory -------------------------------------
  const rail = MARGIN + T.gutter(G.gutter) + " ";
  const cap = (label: string, value: string) =>
    out.push(rail + T.secondary(pad(label, 10)) + T.muted(value));

  cap("tools", `${w.toolCount}`);
  // Only show rows that carry information — an all-"none" block is noise.
  if (w.skills.length) cap("skills", w.skills.slice(0, 4).join(", "));
  if (w.mcp.length)
    cap("mcp", w.mcp.map((s) => `${s.name}(${s.tools})`).join(", "));
  // `off` would read like a user choice; say what's actually true.
  cap("web", w.webMode === "off" ? "unavailable for this model" : w.webMode);

  // --- 3. Where you are ----------------------------------------------------
  out.push("");
  const short = (p: string) =>
    p.length > cols - 10 ? "…" + p.slice(-(cols - 11)) : p;
  out.push(MARGIN + T.muted(short(w.cwd)));
  out.push(
    MARGIN +
      T.muted(`session ${w.sessionId}`) +
      (w.recent.length
        ? T.muted(`  ${G.mid}  recent `) +
          T.secondary(
            w.recent
              .slice(0, 3)
              .map((r) => `${r.id} (${r.age})`)
              .join(", "),
          )
        : ""),
  );

  // --- 4. What to type next -----------------------------------------------
  out.push("");
  const hints: [string, string][] = [
    ["/help", "commands"],
    ["/model", "switch provider"],
    ["/undo", "revert turn"],
    ["/memory", "notes"],
    ["/attach", "add files"],
    ["/new", "fresh session"],
  ];
  if (cols < 76) {
    out.push(
      MARGIN +
        T.accent("/help") +
        T.muted(` ${G.mid} /model ${G.mid} /undo ${G.mid} Ctrl+C exit`),
    );
  } else {
    // Two columns, left-aligned and close together (a table, not a spread).
    const KEY_W = 10;
    const colW = Math.min(34, Math.floor((cols - 2) / 2));
    const cell = (k: string, d: string) => T.accent(pad(k, KEY_W)) + T.muted(d);
    for (let i = 0; i < hints.length; i += 2) {
      const [ak, ad] = hints[i]!;
      const left = cell(ak, ad);
      const b = hints[i + 1];
      const gap = b ? Math.max(2, colW - (KEY_W + width(ad))) : 0;
      const right = b ? cell(b[0], b[1]) : "";
      out.push((MARGIN + left + " ".repeat(gap) + right).trimEnd());
    }
  }
  out.push("");
  return out;
}

export function renderHeader(v: ViewState, cols: number, tick = 0): string[] {
  // ADR 0023: a live elapsed counter. A long turn used to be indistinguishable
  // from a hang because nothing in the chrome ever changed.
  const elapsed =
    v.running && v.startedAt ? fmtDuration(Date.now() - v.startedAt) : "";
  const left = [
    bold(T.primary("WITNESS")),
    T.secondary(v.model || "—"),
    T.muted(v.branch || ""),
    elapsed ? T.accent(elapsed) : "",
  ]
    .filter(Boolean)
    .join(T.muted(` ${G.mid} `));

  const pct = v.contextWindow
    ? Math.round((v.tokens / v.contextWindow) * 100)
    : 0;
  // Never invent a denominator: with no window known, show the count alone
  // rather than a fabricated 200k default (ADR 0023).
  const right = T.muted(
    v.contextWindow
      ? `${fmtTokens(v.tokens)} / ${fmtTokens(v.contextWindow)} (${pct}%)`
      : fmtTokens(v.tokens),
  );

  const gap = Math.max(1, cols - 2 - width(left) - width(right));
  // Trailing spaces are avoided by padding the LEFT side, not the right.
  const line = MARGIN + left + " ".repeat(gap) + right;
  // ADR 0024: while a run is in flight the hairline carries a sliding ● —
  // a Swiss-minimal indeterminate progress bar ("运行滚动条"). Static else.
  const w = Math.max(0, cols - 2);
  const body = G.hairline.repeat(w);
  let ruleBody = T.gutter(body);
  if (v.running && w >= 2) {
    const span = 2 * (w - 1);
    const pos = ((tick % span) + span) % span;
    const x = pos < w ? pos : span - pos; // ping-pong sweep
    ruleBody =
      T.gutter(body.slice(0, x)) +
      T.accent(G.dot) +
      T.gutter(body.slice(x + 1));
  }
  const rule = MARGIN + ruleBody;
  return [line, rule];
}

/**
 * Compact elapsed time for the header and tool meta (ADR 0023).
 * Coarse on purpose: the header repaints every 90ms, so a per-second readout
 * would flicker without adding information.
 */
export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}m${String(s).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, "0")}m`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1)}m`.replace(".0m", "m");
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`.replace(".0k", "k");
  return String(n);
}

// ---------- B. Stream ----------

export function renderUserInput(prompt: string): string[] {
  const lines = prompt.split(/\r?\n/);
  const out = lines.map((line, i) => {
    const prefix = i === 0 ? `${MARGIN}${T.accent(G.caret)} ` : `${MARGIN}  `;
    return `${prefix}${bold(T.primary(line))}`;
  });
  out.push("");
  return out;
}

export function renderThinking(v: ViewState, tick: number): string[] {
  const t = v.thinking;
  if (!t) return [];
  const rail = MARGIN + T.muted(G.thoughtRail) + " ";

  // Collapsed -> a single quiet line.
  if (v.foldReasoning && t.collapsed && !v.expanded) {
    const secs = ((t.durationMs ?? 0) / 1000).toFixed(1);
    return [rail + T.muted(`thought for ${secs}s`), ""];
  }

  const spin = T.muted(SPIN[tick % SPIN.length]!);
  const head = rail + spin + T.muted(" thinking");
  if (!t.text.trim()) return [head, ""];

  const b = budget(4);
  const lines = wrap(italic(T.muted(t.text)), b);
  const out = [head];

  // ADR 0021: live reasoning used to stream unbounded until turn_end, flooding
  // the terminal on long traces. Past the limit, show the LATEST N lines and
  // fold the earlier ones behind one hint line; Ctrl+R still reveals everything.
  // ADR 0024: tail-follow, not head-follow — staring at the opening lines for
  // minutes reads as a frozen TUI. The window scrolls with every new line.
  // `lines` are WRAPPED lines, so a single very long line counts correctly.
  const limit = v.thinkingMaxLines;
  if (limit > 0 && lines.length > limit && !v.expanded) {
    const hidden = lines.length - limit;
    out.push(
      rail + T.muted(`… ${hidden} earlier lines · ctrl+r expand · /fold <n>`),
    );
    for (const l of lines.slice(-limit)) out.push(rail + l);
  } else {
    for (const l of lines) out.push(rail + l);
  }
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
  // ADR 0023: a running tool used to show nothing at all, so a 5-minute bash
  // call looked identical to a frozen UI. Show a live counter instead.
  if (tool.status === "running")
    return fmtDuration(Date.now() - tool.startedAt);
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
    // ADR 0030: cancel stops the whole run, not just this one tool call.
    { key: "[c]", label: "cancel" },
  ];
  const rendered = opts
    .map((o, i) => {
      const text = `${o.key} ${o.label}`;
      return i === c.selected
        ? T.warning(bold(`›${text}`))
        : T.muted(`${G.caret}${text}`).replace(G.caret, " ");
    })
    .join("   ");

  // No extra "press the key" caption: `[y]`/`[n]`/`[a]`/`[c]` already say it, and
  // the footer documents Enter. The one thing the row cannot convey is that you
  // may instead TYPE your reason, which changes the outcome entirely, so that
  // gets a single short line rather than a paragraph.
  return [
    rail + T.warning(bold("confirm")) + "  " + T.secondary(c.summary),
    rail + T.warning("allow execution?") + "   " + rendered,
    rail + T.muted("或直接输入修改要求"),
    "",
  ];
}

// ---------- C. Composer ----------

export function renderComposer(expanded: boolean, cols: number): string[] {
  const rule = MARGIN + T.gutter(G.hairline.repeat(Math.max(0, cols - 2)));
  const prompt = composerPrompt();
  // No right rail: the input line stays open for native text selection.
  return [rule, prompt];
}

/** The live input line prefix (ADR 0023: the painter draws it, not readline). */
export function composerPrompt(): string {
  return `${MARGIN}${T.accent(G.caret)} `;
}

/**
 * Stream heartbeat (ADR 0014 §5): one quiet line while the model or a tool is
 * silent for a while. Only shown past the first few seconds — a "waiting 0s"
 * flicker adds noise, not information.
 */
export function renderWaiting(v: ViewState): string[] {
  const w = v.waiting;
  if (!w || w.waitedMs < 3000) return [];
  const what = w.phase === "stream" ? "model" : "tools";
  return [
    MARGIN + T.muted(`${G.mid} waiting · ${what} · ${fmtDuration(w.waitedMs)}`),
  ];
}

/** Completion popup drawn below/above the composer (no border, dark block only). */
export function renderCompletions(
  items: { label: string; hint?: string }[],
  selected: number,
  cols: number,
): string[] {
  if (!items.length) return [];
  const labelW = Math.min(
    Math.max(...items.map((it) => width(it.label))),
    Math.max(8, Math.floor((cols - 8) * 0.45)),
  );
  const maxRowW = Math.max(12, cols - 1);
  const out: string[] = [];
  for (const [i, it] of items.entries()) {
    const mark = i === selected ? T.accent(G.caret) : " ";
    const rawLabel = clip(it.label, labelW);
    const paddedLabel = pad(rawLabel, labelW);
    const label =
      i === selected ? bold(T.primary(paddedLabel)) : T.secondary(paddedLabel);
    const prefixW = width(`${MARGIN}  ${mark} ${paddedLabel}`);
    const hintBudget = maxRowW - prefixW - 2;
    const hintText =
      it.hint && hintBudget >= 4 ? `  ${clip(it.hint, hintBudget)}` : "";
    const body = `${MARGIN}  ${mark} ${label}${hintText ? T.muted(hintText) : ""}`;
    // Dark block behind the selected row only when ANSI color is active; in
    // plain/NO_COLOR mode avoid trailing spaces (ADR 0018).
    out.push(
      i === selected && isColorEnabled()
        ? T.codeBg(pad(body, Math.max(width(body), maxRowW)))
        : body.trimEnd(),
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
  // ADR 0046: keep ANSI sequences attached, but split VISIBLE text into
  // grapheme clusters so ZWJ emoji / flags / combining marks stay intact.
  const ansi = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const emit = (segment: string): void => {
    if (segment === "\n") {
      out.push(cur);
      cur = "";
      w = 0;
      return;
    }
    const cw = width(segment);
    if (cw === 0) {
      cur += segment; // ANSI / zero-width control
      return;
    }
    if (w + cw > maxCols) {
      out.push(cur);
      cur = "";
      w = 0;
    }
    cur += segment;
    w += cw;
  };
  while ((m = ansi.exec(s))) {
    for (const g of graphemeSplit(s.slice(last, m.index))) emit(g);
    emit(m[0]);
    last = m.index + m[0].length;
  }
  for (const g of graphemeSplit(s.slice(last))) emit(g);
  if (cur) out.push(cur);
  return out;
}
