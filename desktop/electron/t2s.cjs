// Traditional → Simplified Chinese conversion for whisper output.
// Data derived from OpenCC (BYVoid/OpenCC, Apache-2.0) dictionaries
// TSPhrases.txt + TSCharacters.txt: first listed simplified value per
// key, phrase matches win over single characters. Whisper's zh output
// skews Traditional; dictation text should land in the input box in
// Simplified like everything else the user types.
"use strict";

let phrases = {};
let chars = {};
try {
  const data = require("./t2s-data.json");
  phrases = data.phrases ?? {};
  chars = data.chars ?? {};
} catch {
  /* converter identity fallback: text passes through unchanged */
}
const maxPhraseLen = Math.max(1, ...Object.keys(phrases).map((k) => k.length));

function toSimplified(text) {
  if (!text) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    let matched = false;
    const upper = Math.min(maxPhraseLen, text.length - i);
    for (let len = upper; len >= 2; len--) {
      const sub = text.slice(i, i + len);
      const hit = phrases[sub];
      if (hit) {
        out += hit;
        i += len;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const ch = text[i];
    out += chars[ch] ?? ch;
    i += 1;
  }
  return out;
}

module.exports = { toSimplified };
