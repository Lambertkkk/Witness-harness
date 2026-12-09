const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "src");

const MAP = [
  [/max-w-\[520px\]/g, "max-w-[var(--palette-max)]"],
  [/max-w-\[560px\]/g, "max-w-[var(--dialog-max)]"],
  [/\bw-\[520px\]/g, "w-[var(--settings-max)]"],
  [/max-w-\[880px\]/g, "max-w-[var(--transcript-max)]"],
  [/max-w-\[760px\]/g, "max-w-[var(--welcome-max)]"],
  [/max-w-\[320px\]/g, "max-w-[var(--tooltip-max)]"],
  [/max-h-\[320px\]/g, "max-h-[var(--menu-max-height)]"],
  [/max-w-\[240px\]/g, "max-w-[var(--empty-max)]"],
  [/min-w-\[13rem\]/g, "min-w-[var(--popover-min)]"],
  [/min-w-\[10rem\]/g, "min-w-[var(--popover-min)]"],
  [/shadow-\[0_4px_16px_rgb\(0_0_0\/0\.28\)\]/g, "shadow-[var(--shadow-tooltip)]"],
  [/shadow-\[0_8px_28px_rgb\(0_0_0\/0\.34\)\]/g, "shadow-[var(--shadow-menu)]"],
  [/shadow-\[0_12px_40px_rgb\(0_0_0\/0\.45\)\]/g, "shadow-[var(--shadow-overlay)]"],
  [/shadow-\[0_24px_64px_rgb\(0_0_0\/0\.5\)\]/g, "shadow-[var(--shadow-dialog)]"],
  [/rounded-\[3px\]/g, "rounded-[var(--radius-tiny)]"],
  [/\bw-\[2px\]/g, "w-[var(--indicator)]"],
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir)) {
    const p = path.join(dir, e);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e) && !/\.test\./.test(e) && !/token-values/.test(e)) out.push(p);
  }
  return out;
}

let changed = 0;
for (const file of walk(ROOT)) {
  const before = fs.readFileSync(file, "utf8");
  let after = before;
  for (const [re, to] of MAP) after = after.replace(re, to);
  if (after !== before) {
    fs.writeFileSync(file, after, "utf8");
    changed++;
  }
}
console.log(`changed=${changed}`);
