const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "src");

const MAP = [
  [/text-\[16px\]/g, "text-[var(--font-size-section)]"],
  [/\bh-\[1em\]/g, "h-[1em]"],
  [/translate-y-\[0\.15em\]/g, "translate-y-[0.15em]"],
  [/max-w-\[28ch\]/g, "max-w-[var(--transcript-max)]"],
  [/max-w-\[76%\]/g, "max-w-[var(--welcome-max)]"],
  [/max-h-\[70vh\]/g, "max-h-[var(--menu-max-height)]"],
  [/tracking-\[0\.08em\]/g, "tracking-[var(--group-title-letter-spacing)]"],
  [/\bh-\[22px\]/g, "h-[var(--chip-height)]"],
  [/rounded-\[5px\]/g, "rounded-[var(--radius-chip)]"],
  [/\bw-\[16px\]/g, "w-[var(--icon-size)]"],
  [/\bw-\[64px\]/g, "w-[var(--sidebar-width)]"],
  [/max-h-\[min\(58vh,520px\)\]/g, "max-h-[var(--menu-max-height)]"],
  [/\bmin-w-\[16px\]/g, "min-w-[var(--icon-size)]"],
  [/-bottom-\[9px\]/g, "-bottom-[var(--spacing-2)]"],
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir)) {
    const p = path.join(dir, e);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e) && !/\.test\./.test(e) && !/token-values/.test(e)) out.push(p);
  }
  return out;
}

let changed = 0;
for (const file of walk(ROOT)) {
  let s = fs.readFileSync(file, "utf8");
  const before = s;
  for (const [re, to] of MAP) s = s.replace(re, to);
  if (s !== before) { fs.writeFileSync(file, s, "utf8"); changed++; }
}
console.log(`changed=${changed}`);
