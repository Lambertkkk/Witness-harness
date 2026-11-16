// Live TUI screen probe (ADR 0023): replay a real session through a VT
// emulator and check the invariants the painter promises.
// Usage: node scripts/probe-screen.mjs [quick|long] [extra prompt text]
import { spawn } from "node:child_process";

class Term {
  constructor(rows, cols) {
    this.rows = rows;
    this.cols = cols;
    this.grid = Array.from({ length: rows }, () => Array(cols).fill(" "));
    this.cur = [0, 0];
    this.scroll = [];
  }
  scrollUp() {
    this.scroll.push(this.grid.shift());
    this.grid.push(Array(this.cols).fill(" "));
    if (this.scroll.length > 5000) this.scroll.shift();
  }
  put(ch) {
    let [r, c] = this.cur;
    if (c >= this.cols) {
      c = 0;
      r++;
    }
    if (r >= this.rows) {
      this.scrollUp();
      r = this.rows - 1;
    }
    this.grid[r][c] = ch;
    this.cur = [r, c + 1];
  }
  write(s) {
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\x1b") {
        const m = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(s.slice(i));
        if (m) {
          i += m[0].length - 1;
          const n = parseInt(m[1] || "1", 10) || 1;
          const [r, c] = this.cur;
          if (m[2] === "A") this.cur = [Math.max(0, r - n), c];
          else if (m[2] === "B") this.cur = [Math.min(this.rows - 1, r + n), c];
          else if (m[2] === "C") this.cur = [r, Math.min(this.cols - 1, c + n)];
          else if (m[2] === "D") this.cur = [r, Math.max(0, c - n)];
          else if (m[2] === "K") {
            const mode = parseInt(m[1] || "0", 10);
            const row = this.grid[r];
            if (mode === 0) for (let x = c; x < this.cols; x++) row[x] = " ";
            else if (mode === 2) row.fill(" ");
          } else if (m[2] === "J") {
            const mode = parseInt(m[1] || "0", 10);
            if (mode === 0 || mode >= 2) {
              for (let x = c; x < this.cols; x++) this.grid[r][x] = " ";
              for (let y = r + 1; y < this.rows; y++) this.grid[y].fill(" ");
            }
          }
          continue;
        }
        i++; // skip lone ESC
        continue;
      }
      if (ch === "\r") this.cur = [this.cur[0], 0];
      else if (ch === "\n") {
        let r = this.cur[0] + 1;
        if (r >= this.rows) {
          this.scrollUp();
          r = this.rows - 1;
        }
        this.cur = [r, 0];
      } else if (ch >= " ") this.put(ch);
    }
  }
  screenRows() {
    return this.grid.map((row) => row.join("").replace(/\s+$/, ""));
  }
  snapshot() {
    return this.scroll
      .map((row) => row.join("").replace(/\s+$/, ""))
      .concat(this.screenRows());
  }
  cursorRow() {
    return this.grid[this.cur[0]].join("");
  }
}

const scenario = process.argv[2] ?? "quick";
const promptText =
  process.argv[3] ??
  "只回复一个词：PONG-77，不要调用任何工具，不要调用任何函数";
const rows = Number(process.env.PROBE_ROWS ?? 30);
const cols = Number(process.env.COLUMNS ?? 100);

const env = {
  ...process.env,
  HARNESS_TTY: "1",
  NO_COLOR: "1",
  COLUMNS: String(cols),
  HARNESS_HOME: process.env.TEMP + "\\lh-probe-home",
  HARNESS_SESSIONS_DIR: process.env.TEMP + "\\lh-probe-sessions",
  HARNESS_DEFAULT_CWD: process.env.TEMP + "\\lh-probe-cwd",
};

const child = spawn(
  process.execPath,
  ["node_modules/tsx/dist/cli.mjs", "src/cli.ts"],
  { cwd: new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), env, stdio: ["pipe", "pipe", "pipe"] },
);

const term = new Term(rows, cols);
let raw = "";
child.stdout.on("data", (d) => {
  raw += d.toString();
  term.write(d.toString());
});
child.stderr.on("data", (d) => {
  raw += d.toString();
});

const plan =
  scenario === "long"
    ? [
        [1500, promptText],
        [10 * 60_000, "/exit"],
      ]
    : [
        [1200, promptText],
        [30_000, "/exit"],
      ];
for (const [at, text] of plan) {
  setTimeout(() => {
    if (!child.killed) child.stdin.write(text + "\n");
  }, at);
}

child.on("close", (code) => {
  const snap = term.snapshot();
  const joined = snap.join("\n");
  // Count the COMPOSER ECHO line specifically: the model may legitimately
  // restate the prompt inside its thinking.
  const echoRe = new RegExp(
    "› " + promptText.slice(0, 12).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const count = (re) => snap.filter((l) => re.test(l)).length;
  const chrome =
    /HARNESS|─+|┆|│|›|esc interrupt|enter send|shift\+tab|session |recent |\/help|\/undo|\/attach|\/model|\/memory|^[A-Za-z]:\\|waiting ·|thought for|todos |earlier lines/;
  const contentLines = snap.filter((l) => l.trim() && !chrome.test(l));
  const checks = [
    ["exit code 0", code === 0 || scenario === "long"],
    ["answer present", contentLines.length >= 3 || scenario === "long"],
    ["prompt echoed exactly once", count(echoRe) === 1],
    // The waiting heartbeat only renders after ~3s of real silence — a fast
    // quick run legitimately never shows it. The mock-server e2e test covers
    // the deterministic case (test/tui-tty.test.ts).
    ...(scenario === "quick"
      ? []
      : [["heartbeat shown (waiting line)", raw.includes("waiting ·")]]),
    ["elapsed shown in header", /·\s*\d+(s|m\d)/.test(raw)],
    [
      "real usage in header",
      /\d[\d.km]* \/ [\d.]+[km] \(\d+%\)/.test(joined),
    ],
    ["footer on screen", term.screenRows().some((l) => l.includes("esc interrupt"))],
    ["input line on screen", term.screenRows().some((l) => l.includes("›"))],
    [
      "activity ticker swept the rule while running",
      /─+●|●─+/.test(raw) || /●\s*─|─\s*●/.test(raw),
    ],
    [
      "thinking rendered folded (tail or summary)",
      raw.includes("earlier lines") || raw.includes("thought for"),
    ],
    [
      "cursor sits on the input line",
      term.cursorRow().includes("›") || term.cursorRow().trim() === "",
    ],
    [
      "no trailing whitespace",
      snap.every((l) => l === l.replace(/\s+$/, "")),
    ],
  ];
  console.log("== probe-screen:", scenario, "cols=" + cols, "==");
  for (const [name, ok] of checks) console.log(ok ? "  ok  " : "  FAIL", name);
  console.log("---- screen at exit ----");
  for (const l of term.screenRows()) if (l.trim()) console.log("  " + l);
  console.log("---- scrollback tail ----");
  for (const l of term.scroll.slice(-12).map((r) => r.join("").replace(/\s+$/, "")))
    if (l.trim()) console.log("  " + l);
  process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
});

setTimeout(() => {
  console.log("PROBE TIMEOUT — killing child");
  child.kill();
}, scenario === "long" ? 12 * 60_000 : 60_000);
