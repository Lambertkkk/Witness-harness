// Generates build/icon.ico (and build/icon.png) for the Witness orbit logo.
// Pure Node (zlib only): rasterizes the same geometry as
// src/ui/primitives/Logo.tsx (orbit variant: three broken ring arcs around
// a filled centre dot) onto a near-black circular disc (transparent
// corners), encodes a PNG, and wraps it in an ICO container
// (PNG-compressed 256x256 entry, which Windows accepts).
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 256;
const CENTER = SIZE / 2;
const RADIUS = 92; // orbit ring r=11.5 on a 32 grid, scaled x8
const DOT_RADIUS = 20.8; // centre dot r=2.6 on a 32 grid, scaled x8
const DISC_RADIUS = 126; // circular icon disc on the 256 canvas (2px margin)
const STROKE = 14; // logo strokeWidth=2 scaled x8 = 16; 14 keeps the arc gaps open at small sizes
const BG = [13, 13, 13]; // --color-sidebar (#0d0d0d)
const FG = [255, 255, 255]; // --color-primary (dark theme)

// Logo geometry on the 32 grid; map v -> CENTER + (v - 16) * (SIZE / 32).
const sx = (v) => CENTER + (v - 16) * (SIZE / 32);
const sy = sx;

// Orbit arcs on the 32 grid (Logo.tsx Orbit): [startDeg, endDeg] in screen
// coordinates (atan2 with y down, clockwise positive) plus scaled endpoints
// for the round caps at each arc end.
const ARCS = [
  { from: [-90, 10], a: [16, 4.5], b: [27.32, 18] },
  { from: [30, 130], a: [25.96, 21.75], b: [8.61, 24.81] },
  { from: [150, 250], a: [6.04, 21.75], b: [12.07, 5.19] },
].map(({ from, a, b }) => ({
  from,
  a: [sx(a[0]), sy(a[1])],
  b: [sx(b[0]), sy(b[1])],
}));

function angleInArc(deg, start, end) {
  const norm = (v) => ((v % 360) + 360) % 360;
  const s = norm(start);
  const e = norm(end);
  return s <= e ? deg >= s && deg <= e : deg >= s || deg <= e;
}

/** 0 = background, 1 = full logo stroke, with ~1px anti-aliasing. */
function logoCoverage(x, y) {
  const dx = x - CENTER;
  const dy = y - CENTER;
  const dCenter = Math.hypot(dx, dy);
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  let d = Infinity;
  // Filled centre dot.
  if (dCenter <= DOT_RADIUS) d = 0;
  for (const arc of ARCS) {
    if (angleInArc(deg, arc.from[0], arc.from[1])) {
      d = Math.min(d, Math.abs(dCenter - RADIUS));
    } else {
      // Round caps: nearest arc endpoint.
      d = Math.min(
        d,
        Math.hypot(x - arc.a[0], y - arc.a[1]),
        Math.hypot(x - arc.b[0], y - arc.b[1]),
      );
    }
  }
  const half = STROKE / 2;
  if (d < half - 0.5) return 1;
  if (d > half + 0.5) return 0;
  return half + 0.5 - d;
}

function inDisc(x, y) {
  return Math.hypot(x - CENTER, y - CENTER) <= DISC_RADIUS;
}

// ---- PNG encoding (truecolor+alpha, filter 0 rows) ----
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(pixels) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
  for (let y = 0; y < SIZE; y++) {
    const row = y * (1 + SIZE * 4);
    raw[row] = 0; // filter: none
    pixels.copy(raw, row + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodeIco(png) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // image count
  header[6] = 0; // width 256 (0 means 256)
  header[7] = 0; // height 256
  header[8] = 0; // palette colors
  header[9] = 0; // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14); // bytes in resource
  header.writeUInt32LE(22, 18); // offset of PNG data
  return Buffer.concat([header, png]);
}

// ---- rasterize ----
const pixels = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4;
    if (!inDisc(x + 0.5, y + 0.5)) {
      pixels[i + 3] = 0; // transparent outside the disc
      continue;
    }
    const cov = logoCoverage(x + 0.5, y + 0.5);
    for (let c = 0; c < 3; c++) {
      pixels[i + c] = Math.round(BG[c] + (FG[c] - BG[c]) * cov);
    }
    pixels[i + 3] = 255;
  }
}

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "build");
mkdirSync(outDir, { recursive: true });
const png = encodePng(pixels);
writeFileSync(join(outDir, "icon.png"), png);
writeFileSync(join(outDir, "icon.ico"), encodeIco(png));
console.log(`[icon] wrote ${join(outDir, "icon.ico")} (${png.length} byte PNG payload)`);
