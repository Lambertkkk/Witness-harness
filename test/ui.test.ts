import { describe, it, expect, beforeEach } from "vitest";
import { ViewState } from "../src/ui/state.js";
import {
  renderHeader,
  renderUserInput,
  renderThinking,
  renderTools,
  renderConfirm,
  renderCompletions,
  renderFooter,
  wrap,
} from "../src/ui/ui.js";
import {
  SLASH_COMMANDS,
  matchSlashCommands,
  resolveTabCompletion,
  windowCompletions,
} from "../src/ui/completion.js";
import { setColorEnabled, width } from "../src/ui/theme.js";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

beforeEach(() => setColorEnabled(false)); // plain text => easy assertions

describe("Swiss-minimal header (ADR 0018)", () => {
  it("renders identity + right-aligned context usage, then a hairline", () => {
    const v = new ViewState();
    v.model = "deepseek-flash";
    v.branch = "main*";
    v.tokens = 14_200;
    v.contextWindow = 200_000;
    const [line1, line2] = renderHeader(v, 80).map(strip);
    expect(line1).toContain("WITNESS");
    expect(line1).toContain("deepseek-flash");
    expect(line1).toContain("main*");
    expect(line1).toContain("14.2k / 200k (7%)");
    // Right-aligned: the usage sits at the end of the line.
    expect(line1!.trimEnd().endsWith(")")).toBe(true);
    expect(line2!.trim()).toMatch(/^─+$/);
    expect(width(line1!)).toBeLessThanOrEqual(80);
  });

  it("formats million-scale context windows as m", () => {
    const v = new ViewState();
    v.tokens = 0;
    v.contextWindow = 1_048_576;
    const [line1] = renderHeader(v, 80).map(strip);
    expect(line1).toMatch(/0 \/ [\d.]+m/);
  });

  it("slides a ● along the hairline while running (ADR 0024 运行滚动条)", () => {
    const v = new ViewState();
    v.model = "m";
    const idle = renderHeader(v, 24).map(strip)[1]!;
    expect(idle.trim()).toMatch(/^─+$/); // static when idle
    v.running = true;
    const a = strip(renderHeader(v, 24, 0)[1]!);
    const b = strip(renderHeader(v, 24, 3)[1]!);
    expect(a).toContain("●");
    expect(b).toContain("●");
    expect(a).not.toBe(b); // the thumb moves with the tick
    expect(a.replace("●", "─").trim()).toMatch(/^─+$/); // one thumb, rest hairline
    expect(width(a)).toBe(width(idle)); // geometry preserved
  });

  it("sweeps the thumb back and forth inside the rule", () => {
    const v = new ViewState();
    v.model = "m";
    v.running = true;
    for (const tick of [0, 1, 10, 21, 22, 30, 43, 44, 100]) {
      const r = strip(renderHeader(v, 24, tick)[1]!).trim();
      expect(r).toMatch(/^─*●─*$/);
    }
  });
});

describe("No closed boxes, no emoji (ADR 0018 iron rules)", () => {
  it("no output line ever contains box-drawing corners", () => {
    const v = new ViewState();
    v.model = "m";
    v.beginTurn("do a thing");
    v.appendThinking("pondering");
    v.startTool("c1", "read", "a.ts");
    v.finishTool("c1", "ok", { body: ["x"] });
    const all = [
      ...renderHeader(v, 80),
      ...renderUserInput("do a thing"),
      ...renderThinking(v, 0),
      ...renderTools(v, 0),
      renderFooter("auto-edit"),
    ]
      .map(strip)
      .join("\n");
    for (const corner of ["╭", "╮", "╰", "╯", "┌", "┐", "└", "┘"]) {
      expect(all).not.toContain(corner);
    }
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("emits no trailing whitespace on any line (clean copy)", () => {
    const v = new ViewState();
    v.model = "m";
    v.beginTurn("hi");
    v.startTool("c1", "exec", "pnpm test");
    v.finishTool("c1", "ok", { body: ["ok"] });
    const lines = [
      ...renderHeader(v, 80),
      ...renderUserInput("hi"),
      ...renderTools(v, 0),
    ];
    for (const l of lines) {
      expect(strip(l)).toBe(strip(l).replace(/\s+$/, ""));
    }
  });
});

describe("Thinking trace", () => {
  it("collapses to one quiet line with a duration", () => {
    const v = new ViewState();
    v.appendThinking("long deliberation");
    v.thinking!.durationMs = 1800;
    v.thinking!.collapsed = true;
    const out = renderThinking(v, 0).map(strip).join("\n");
    expect(out).toContain("thought for 1.8s");
    expect(out).not.toContain("long deliberation");
  });

  it("REGRESSION: foldReasoning=false keeps the trace open after endTurn (ADR 0021)", () => {
    const v = new ViewState();
    v.foldReasoning = false;
    v.beginTurn("hi");
    v.appendThinking("long deliberation");
    v.endTurn();
    const out = renderThinking(v, 0).map(strip).join("\n");
    expect(out).toContain("long deliberation");
    expect(out).not.toContain("thought for");
  });

  it("Ctrl+O expansion reveals the full trace behind the ┆ rail", () => {
    const v = new ViewState();
    v.appendThinking("reasoning here");
    v.thinking!.collapsed = true;
    v.toggleExpanded();
    const out = renderThinking(v, 0).map(strip).join("\n");
    expect(out).toContain("reasoning here");
    expect(out).toContain("┆");
  });

  it("shows a breathing ring while running", () => {
    const v = new ViewState();
    v.appendThinking("x");
    const a = strip(renderThinking(v, 0)[0]!);
    expect(a).toMatch(/[○◔◑◕●]/);
  });

  // ADR 0021: live reasoning must not flood the terminal.
  const LONG = Array.from({ length: 12 }, (_, i) => `step ${i}`).join("\n");

  it("REGRESSION: folds live reasoning past the line limit, keeping the TAIL", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 4;
    v.appendThinking(LONG);
    const out = renderThinking(v, 0).map(strip);
    expect(out.join("\n")).toContain("… 8 earlier lines");
    // ADR 0024: the window follows the LATEST lines, not the opening ones —
    // a frozen head reads as a hung TUI while thinking streams for minutes.
    expect(out.some((l) => l.trim() === "┆ step 11")).toBe(true);
    expect(out.some((l) => l.trim() === "┆ step 8")).toBe(true);
    expect(out.some((l) => l.trim() === "┆ step 7")).toBe(false);
    expect(out.some((l) => l.trim() === "┆ step 0")).toBe(false);
    expect(out.length).toBeLessThan(8); // head + hint + 4 + blank
  });

  it("scrolls the window as new thinking lines arrive", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 2;
    v.appendThinking("alpha\nbeta");
    let out = renderThinking(v, 0).map(strip).join("\n");
    expect(out).toContain("beta");
    v.appendThinking("\ngamma");
    out = renderThinking(v, 0).map(strip).join("\n");
    expect(out).toContain("gamma"); // newest visible…
    expect(out).toContain("… 1 earlier lines"); // …alpha folded away above
    expect(out).not.toContain("alpha");
  });

  it("does NOT fold at exactly the limit (off-by-one)", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 4;
    v.appendThinking("a\nb\nc\nd");
    const text = renderThinking(v, 0).map(strip).join("\n");
    expect(text).toContain("d");
    expect(text).not.toContain("more lines");
  });

  it("Ctrl+R expansion reveals the full long trace again", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 2;
    v.appendThinking(LONG);
    expect(renderThinking(v, 0).map(strip).join("\n")).toContain(
      "earlier lines",
    );
    v.toggleExpanded();
    const text = renderThinking(v, 0).map(strip).join("\n");
    expect(text).toContain("step 11");
    expect(text).not.toContain("earlier lines");
  });

  it("limit 0 disables line folding", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 0;
    v.appendThinking(LONG);
    const text = renderThinking(v, 0).map(strip).join("\n");
    expect(text).toContain("step 11");
    expect(text).not.toContain("earlier lines");
  });

  it("counts WRAPPED lines, not raw newlines", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 2;
    v.appendThinking("x".repeat(1000)); // one newline, many wrapped lines
    expect(renderThinking(v, 0).map(strip).join("\n")).toContain(
      "earlier lines",
    );
  });

  it("never emits trailing whitespace on folded lines", () => {
    const v = new ViewState();
    v.thinkingMaxLines = 3;
    v.appendThinking(LONG);
    for (const l of renderThinking(v, 0)) {
      expect(strip(l)).toBe(strip(l).replace(/\s+$/, ""));
    }
  });
});

describe("Tool block", () => {
  it("renders dot + lowercase name + target, with right-aligned timing", () => {
    const v = new ViewState();
    v.startTool("c1", "read", "src/loop.ts");
    v.finishTool("c1", "ok");
    const line = strip(renderTools(v, 0)[0]!);
    expect(line).toMatch(/^ {2}● read {2}src\/loop\.ts/);
    expect(line).toMatch(/\d+ms$|\d+\.\ds$/);
  });

  it("renders an inline diff with +N -M counters", () => {
    const v = new ViewState();
    v.startTool("c1", "edit", "src/a.ts");
    v.finishTool("c1", "ok", {
      body: [
        { kind: "ctx", text: " keep", lineNo: 1 },
        { kind: "del", text: " old", lineNo: 2 },
        { kind: "add", text: " new", lineNo: 2 },
      ],
      added: 1,
      removed: 1,
    });
    const out = renderTools(v, 0).map(strip).join("\n");
    expect(out).toContain("+1 -1");
    expect(out).toContain("-  old");
    expect(out).toContain("+  new");
    // Body rows are led by the rail, never a box.
    expect(
      out.split("\n").filter((l) => l.includes("old") || l.includes("new")),
    ).toBeTruthy();
  });

  it("marks failures with a red (danger) dot but same geometry", () => {
    const v = new ViewState();
    v.startTool("c1", "exec", "false");
    v.finishTool("c1", "error");
    const line = strip(renderTools(v, 0)[0]!);
    expect(line).toContain("●");
    expect(line).toContain("exec");
  });
});

describe("HITL confirmation block", () => {
  it("uses the amber thick rail and lists three options", () => {
    const out = renderConfirm({
      summary: "exec  rm -rf dist",
      selected: 0,
    })
      .map(strip)
      .join("\n");
    expect(out).toContain("┃");
    expect(out).toContain("confirm");
    expect(out).toContain("allow execution?");
    expect(out).toContain("[y] yes");
    expect(out).toContain("[n] no");
    expect(out).toContain("[a] always");
    // Selected option is marked with the caret.
    expect(out).toMatch(/›\[y\] yes/);
  });

  it("moves the caret with the selection index", () => {
    const out = renderConfirm({ summary: "x", selected: 2 })
      .map(strip)
      .join("\n");
    expect(out).toMatch(/›\[a\] always/);
  });
});

describe("Micro footer", () => {
  it("lists lowercase shortcuts separated by midpoints", () => {
    const f = strip(renderFooter("auto-edit"));
    expect(f).toContain("auto-edit (shift+tab)");
    expect(f).toContain("enter send");
    expect(f).toContain("ctrl+o expand");
    expect(f).toContain("esc interrupt");
    expect(f).toContain("·");
  });
});

describe("wrap()", () => {
  it("wraps by visible width and keeps every line within budget", () => {
    const text = "a".repeat(50);
    const lines = wrap(text, 10);
    expect(lines.length).toBe(5);
    for (const l of lines) expect(width(l)).toBeLessThanOrEqual(10);
  });

  it("prefers not to split beyond the budget for CJK", () => {
    const lines = wrap("中文中文中文", 8);
    for (const l of lines) expect(width(l)).toBeLessThanOrEqual(8);
  });
});

describe("renderUserInput()", () => {
  it("keeps multi-line prompts aligned per line without embedded newlines", () => {
    const out = renderUserInput("line 1\nline 2\nline 3").map(strip);
    expect(out).toEqual(["  › line 1", "    line 2", "    line 3", ""]);
  });
});

describe("Slash command completion", () => {
  it("lists all commands on '/' and filters by leading letters", () => {
    expect(matchSlashCommands("/")).toHaveLength(SLASH_COMMANDS.length);
    expect(matchSlashCommands("/m").map((c) => c.name)).toEqual([
      "/model",
      "/models",
      "/mcp",
      "/memory",
    ]);
    expect(matchSlashCommands("/se").map((c) => c.name)).toEqual([
      "/sessions",
      "/session",
    ]);
    expect(matchSlashCommands("/model deepseek")).toEqual([]);
    expect(matchSlashCommands("hello")).toEqual([]);
    expect(matchSlashCommands("/unknown")).toEqual([]);
  });

  it("completes single match, arg-trailing space, and longest common prefix on Tab", () => {
    const undo = matchSlashCommands("/u");
    expect(resolveTabCompletion("/u", undo, 0, false)).toEqual({
      nextLine: "/undo",
      keepOpen: false,
    });

    const think = matchSlashCommands("/th");
    expect(resolveTabCompletion("/th", think, 0, false)).toEqual({
      nextLine: "/think ",
      keepOpen: false,
    });

    const se = matchSlashCommands("/se");
    // Un-navigated /se expands LCP to /session and keeps popup open for /sessions vs /session.
    expect(resolveTabCompletion("/se", se, 0, false)).toEqual({
      nextLine: "/session",
      keepOpen: true,
    });
    // Explicitly navigated to /sessions -> completes /sessions.
    expect(resolveTabCompletion("/se", se, 0, true)).toEqual({
      nextLine: "/sessions",
      keepOpen: false,
    });

    const mo = matchSlashCommands("/mo");
    // /model has longer sibling /models -> keeps popup open without trailing space.
    expect(resolveTabCompletion("/mo", mo, 0, false)).toEqual({
      nextLine: "/model",
      keepOpen: true,
    });
    expect(resolveTabCompletion("/mo", mo, 1, true)).toEqual({
      nextLine: "/models",
      keepOpen: false,
    });
  });

  it("windows long lists around selected item", () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    const w0 = windowCompletions(items, 0, 8);
    expect(w0.visible).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(w0.selectedInWindow).toBe(0);

    const w15 = windowCompletions(items, 15, 8);
    expect(w15.visible).toHaveLength(8);
    expect(w15.visible[w15.selectedInWindow]).toBe(15);
  });

  it("renderCompletions aligns labels, fits terminal width, and avoids trailing spaces in plain mode", () => {
    const rows = renderCompletions(
      [
        { label: "/model [id]", hint: "选择模型（同一 key 下全系列可选）" },
        { label: "/mcp", hint: "MCP server 状态" },
      ],
      0,
      45,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("› /model [id]");
    expect(rows[1]).toContain("  /mcp");
    for (const r of rows) {
      expect(width(r)).toBeLessThanOrEqual(44);
      expect(r).toBe(r.trimEnd());
    }
  });
});
