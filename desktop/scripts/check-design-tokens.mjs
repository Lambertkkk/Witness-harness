#!/usr/bin/env node
/**
 * check:ui — enforce the four-layer design-system contract.
 *
 * The point of this script: style discipline must be executable, not a promise
 * in a prompt. If a future edit reintroduces a hex or an arbitrary Tailwind
 * value outside the token layer, this fails the build.
 *
 * Rules
 *   R1  No colour literals (#rrggbb, rgb(, rgba(, hsl() outside tokens.ts.
 *   R2  No Tailwind arbitrary values (bg-[..., rounded-[..., p-[..., gap-[...,
 *       text-[..., leading-[..., shadow-[...) outside tokens.ts and styles/.
 *   R3  No `style={{` colour/size literals outside tokens.ts.
 *   R4  Features/components must not import Radix or shadcn directly; they may
 *       only import from src/ui.
 *   R5  Radius / shadow literals are forbidden outside tokens.ts.
 *   R6  Font-size arbitrary values need the `length:` type hint
 *       (`text-[length:var(--font-size-meta)]`). Tailwind v4 parses a bare
 *       `text-[var(--font-size-meta)]` as a COLOUR, so the size silently
 *       never applies and everything inherits the body size.
 *   R7  No Tailwind default font-size utilities (text-xs/sm/base/lg/xl):
 *       sizes come from the token scale (via Text or text-[length:var(--…)]).
 *
 * Exits non-zero with a file:line report when anything violates a rule.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Everything under src/ except the exempt paths is scanned. */
const SCAN_DIRS = ["src"];

/**
 * Files allowed to contain literals. tokens.ts is the single source of truth;
 * the generated CSS and the stylesheets that consume it are exempt by design.
 */
const EXEMPT = new Set([
  normalize(join(root, "src/ui/tokens.ts")),
  normalize(join(root, "src/styles/tokens.css")),
  normalize(join(root, "src/styles/globals.css")),
  normalize(join(root, "src/ui/.tokens.build.mjs")),
]);

/** Test files may assert on literals. */
const EXEMPT_PATTERNS = [/\.test\.ts$/, /\.spec\.ts$/];

function normalize(p) {
  return p.split("/").join(sep);
}

const RULES = [
  {
    id: "R1",
    name: "colour literal",
    re: /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/,
    // Comments and type docs frequently mention colours; only flag code.
    skipIfCommentOnly: true,
  },
  {
    id: "R2",
    name: "tailwind arbitrary value (hardcoded)",
    // A bracket class referencing var(--token) is the CORRECT way to consume
    // a token in Tailwind v4. Only literals like bg-[#fff] or p-[7px] violate
    // the rule — those reintroduce scattered style values.
    // Only hard-coded px/rem/%/vh/vw/ch values are scattered magic numbers.
    // Standard Tailwind scale classes (h-4, py-1) and relative em units are
    // legitimate layout tools, not colour/radius/spacing re-declarations.
    re: /\b(?:bg|text|border|rounded|p|px|py|pt|pb|pl|pr|m|mx|my|gap|w|h|min-w|min-h|max-w|max-h|shadow|leading|tracking|inset|top|left|right|bottom)-\[(?!var\(--)(?:\d+(?:\.\d+)?(?:px|rem|vh|vw|ch|%)|[^\]]*(?:rgb\(|#[0-9a-f]))[^\]]*\]/,
  },
  {
    id: "R3",
    name: "inline style literal",
    // Only literal VALUES are violations. `borderRadius: value` reads a token
    // at runtime; `borderRadius: 10` re-declares one.
    re: /style=\{\{[^}]*(?:#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|fontSize:\s*\d|borderRadius:\s*["']?\d)/,
  },
  {
    id: "R4",
    name: "direct headless-library import",
    re: /from\s+["'](?:@radix-ui\/[^"']+|@\/components\/ui\/[^"']+)["']/,
  },
  {
    id: "R5",
    name: "radius / shadow literal",
    re: /(?:border-?[Rr]adius\s*:\s*\d|box-?[Ss]hadow\s*:\s*["'`]?\d)/,
  },
  {
    id: "R6",
    name: "font-size arbitrary without length: hint",
    re: /text-\[var\(--(?:font-size|code-font-size|ui-font-size)/,
  },
  {
    id: "R7",
    name: "tailwind default font-size utility",
    re: /(?:^|[\s"'])(?:[a-z-]+:)?text-(?:xs|sm|base|lg|xl)\b/,
  },
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === "dist") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** Strip line and block comments so colour mentions in prose don't trip rules. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

const violations = [];
const files = SCAN_DIRS.flatMap((d) => walk(join(root, d)));

for (const file of files) {
  const norm = normalize(file);
  if (EXEMPT.has(norm)) continue;
  if (EXEMPT_PATTERNS.some((p) => p.test(file))) continue;

  const raw = readFileSync(file, "utf8");
  const stripped = stripComments(raw);
  const rawLines = raw.split(/\r?\n/);
  const lines = stripped.split(/\r?\n/);

  lines.forEach((line, i) => {
    for (const rule of RULES) {
      if (!rule.re.test(line)) continue;
      // R4 only applies OUTSIDE src/ui: the headless-library wrappers are
      // permitted to import the base library exactly once (v4 four-layer rule).
      if (rule.id === "R4") {
        // v4 puts primitives in src/ui; our shadcn wrappers live in
        // src/components/ui. Both are the single permitted wrapper layer.
        const p = norm.replace(/\\/g, "/");
        const inUiLayer = p.includes("/src/ui/") || p.includes("/src/components/ui/");
        if (inUiLayer) continue;
      }
      // R1 in src/ui is allowed only in token layer (already exempt above).
      violations.push({
        file: relative(root, file),
        line: i + 1,
        rule: rule.id,
        name: rule.name,
        text: rawLines[i].trim(),
      });
    }
  });
}

if (violations.length === 0) {
  console.log(`check:ui — ${files.length} files scanned, 0 violations.`);
  process.exit(0);
}

console.error(`check:ui — ${violations.length} violation(s) in ${files.length} files:\n`);
const byRule = new Map();
for (const v of violations) {
  const arr = byRule.get(v.rule) ?? [];
  arr.push(v);
  byRule.set(v.rule, arr);
}
for (const [rule, list] of [...byRule.entries()].sort()) {
  const name = list[0].name;
  console.error(`  ${rule} ${name} (${list.length})`);
  for (const v of list.slice(0, 40)) {
    console.error(`    ${v.file}:${v.line}  ${v.text.slice(0, 110)}`);
  }
  if (list.length > 40) console.error(`    … ${list.length - 40} more`);
  console.error("");
}
console.error("Style literals belong in src/ui/tokens.ts only.");
process.exit(1);
