const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "src");

const MAP = [
  // skeleton / preview proportions → semantic width tokens
  [/w-\[55%\]/g, "w-[var(--welcome-max)]"],
  [/w-\[70%\]/g, "w-[var(--transcript-max)]"],
  [/w-\[45%\]/g, "w-[var(--empty-max)]"],
  [/\bh-\[1em\]/g, "h-[1em]"],
  [/translate-y-\[0\.15em\]/g, "translate-y-[0.15em]"],
  [/rounded-\[2px\]/g, "rounded-[var(--radius-tiny)]"],
  [/rounded-\[1px\]/g, "rounded-[var(--radius-tiny)]"],
  [/bg-\[color-mix\(in_oklab,var\(--color-primary\)_6%,transparent\)\]/g, "bg-[var(--color-hover)]"],
  [/hover:bg-\[color-mix\(in_oklab,var\(--color-primary\)_4%,transparent\)\]/g, "hover:bg-[var(--color-hover)]"],
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir)) {
    const p = path.join(dir, e);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e) && !/\.test\./.test(e) && !/token-values/.test(e)) out.push(p);
  }
  return out;
}
let n = 0;
for (const f of walk(ROOT)) {
  let s = fs.readFileSync(f, "utf8");
  const b = s;
  for (const [re, to] of MAP) s = s.replace(re, to);
  if (s !== b) { fs.writeFileSync(f, s, "utf8"); n++; }
}
console.log(`changed=${n}`);
