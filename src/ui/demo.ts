/**
 * Offline demo: replays a full state flow with NO API calls (ADR 0018).
 * Purpose is visual evaluation of the Swiss-minimal renderer.
 *
 * Flow: user prompt -> thinking (expand/collapse) -> read tool
 *       -> edit tool with inline diff -> HITL confirm -> final answer.
 */
import { ViewState } from "./state.js";
import type { DiffLine } from "./state.js";
import {
  renderHeader,
  renderUserInput,
  renderThinking,
  renderTools,
  renderConfirm,
  renderComposer,
  renderFooter,
} from "./ui.js";
import { T, G, MARGIN, bold } from "./theme.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Compose one static frame from the current view state (for the demo). */
function frame(v: ViewState, tick: number): string {
  const cols = process.stdout.columns ?? 100;
  const lines: string[] = [];
  lines.push(...renderHeader(v, cols, tick), "");
  if (v.userPrompt) lines.push(...renderUserInput(v.userPrompt));
  lines.push(...renderThinking(v, tick));
  lines.push(...renderTools(v, tick));
  if (v.answer) {
    for (const l of v.answer.split("\n"))
      lines.push(`${MARGIN}${T.primary(l)}`);
    lines.push("");
  }
  if (v.confirm) lines.push(...renderConfirm(v.confirm));
  lines.push(...renderComposer(v.expanded, cols));
  lines.push(renderFooter(v.permissionMode || "workspace-write"));
  return lines.join("\n");
}

export async function runDemo(): Promise<void> {
  const v = new ViewState();
  v.model = "deepseek-v4.1-flash";
  v.provider = "deepseek";
  v.branch = "main*";
  v.tokens = 14_200;
  v.contextWindow = 200_000;
  v.permissionMode = "workspace-write";

  let tick = 0;
  let painted = 0;

  const paint = async (ms = 0) => {
    const text = frame(v, tick++);
    const lines = text.split("\n");
    const out: string[] = [];
    // In-place redraw of ONLY the region we own: move up to its first line,
    // clear each line as we rewrite it, then drop anything left over.
    // Scrollback above the region is never touched.
    if (painted > 0) out.push(`\x1b[${painted}A\r`);
    for (const l of lines) out.push("\x1b[2K" + l + "\n");
    if (painted > lines.length) out.push("\x1b[J"); // erase the now-unused tail rows
    process.stdout.write(out.join(""));
    painted = lines.length;
    if (ms) await sleep(ms);
  };

  // 1) User prompt.
  v.beginTurn("fix the flaky retry test in src/loop.test.ts");
  await paint(700);

  // 2) Thinking streams in.
  const thought =
    "The test flakes when the retry backoff overlaps the timeout. " +
    "I should read the retry implementation, then check whether the test " +
    "uses a real timer instead of fake ones.";
  for (const word of thought.split(" ")) {
    v.appendThinking(word + " ");
    await paint(45);
  }
  v.thinking!.durationMs = 1800;
  v.thinking!.collapsed = true;

  // 3) read tool.
  const readCall = "c1";
  v.startTool(readCall, "read", "src/loop.ts:120-168");
  await paint(500);
  v.finishTool(readCall, "ok", {
    body: [
      "    120  while (attempt <= maxRetries) {",
      "    121    try {",
      "    122      return yield* streamOnce(...)",
      "    123    } catch (err) {",
      "    124      if (!isRetryable(err)) throw err",
      "    125      await sleep(1000 * 2 ** attempt)",
      "    126    }",
      "    127  }",
    ],
  });
  v.tokens = 15_400;
  await paint(400);

  // 4) edit tool with an inline diff.
  const editCall = "c2";
  v.startTool(editCall, "edit", "src/loop.ts");
  await paint(300);
  const diff: DiffLine[] = [
    { kind: "ctx", text: "  async *stream(...) {", lineNo: 118 },
    { kind: "del", text: "    await sleep(1000 * 2 ** attempt)", lineNo: 125 },
    {
      kind: "add",
      text: "    // Cap the backoff so tests using real timers",
      lineNo: 125,
    },
    {
      kind: "add",
      text: "    const delay = Math.min(20, 1000 * 2 ** attempt)",
      lineNo: 126,
    },
    { kind: "add", text: "    await sleep(delay)", lineNo: 127 },
    { kind: "ctx", text: "  }", lineNo: 128 },
  ];
  v.finishTool(editCall, "ok", { body: diff, added: 3, removed: 1 });
  v.tokens = 16_900;
  await paint(700);

  // 5) HITL confirmation.
  v.confirm = {
    summary: "exec  pnpm vitest run src/loop.test.ts",
    selected: 0,
  };
  await paint(900);
  v.confirm.selected = 2; // simulate pressing Tab twice
  await paint(900);

  // 6) Resolve + final answer.
  v.confirm = null;
  const execCall = "c3";
  v.startTool(execCall, "exec", "pnpm vitest run src/loop.test.ts");
  await paint(600);
  v.finishTool(execCall, "ok", {
    body: [
      "  src/loop.test.ts (6 tests) 412ms",
      "  Test Files  1 passed (1)",
      "       Tests  6 passed (6)",
    ],
  });
  v.endTurn();
  // Keep the scripted thinking duration readable (measure the real one is a
  // demo artifact, not a product signal).
  if (v.thinking) v.thinking.durationMs = 1800;

  v.answer = [
    "Capped the retry backoff at 20ms so the flaky test no longer races",
    "its own timer. All 6 tests pass.",
    "",
    "Changed:  src/loop.ts (+3 -1)",
  ].join("\n");
  v.tokens = 17_300;
  await paint(0);

  // 7) Expand, to show Ctrl+O behaviour.
  await sleep(1200);
  v.expanded = true;
  await paint(1500);
  v.expanded = false;
  await paint(0);
  process.stdout.write("\n");
}

/** Entry used by `witness --demo`. */
export async function maybeRunDemo(argv: string[]): Promise<boolean> {
  if (!argv.includes("--demo")) return false;
  await runDemo();
  return true;
}

void bold;
void G;
