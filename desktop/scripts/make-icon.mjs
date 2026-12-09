// Generates build/icon.ico (and build/icon.png) for the Witness aperture logo.
// Pure Node (zlib only): rasterizes the same geometry as
// src/ui/primitives/Logo.tsx (aperture variant) onto a near-black rounded
// square, encodes a PNG, and wraps it in an ICO container (PNG-compressed
// 256x256 entry, which Windows accepts).
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 256;
const CENTER = SIZE / 2;
const RADIUS = 100; // logo circle r=12.5 on a 32 grid, scaled x8
const STROKE = 7; // logo strokeWidth=2, scaled (kept chunky for small sizes)
const BG = [13, 13, 13]; // --color-sidebar (#0d0d0d)
const FG = [255, 255, 255]; // --color-primary (dark theme)

// Logo geometry on the 32 grid; map v -> CENTER + (v - 16) * (SIZE / 32).
const sx = (v) => CENTER + (v - 16) * (SIZE / 32);
const sy = sx;

const HEX = [
  [23.5, 16],
  [19.75, 22.49],
  [12.25, 22.49],
  [8.5, 16],
  [12.25, 9.51],
  [19.75, 9.51],
].map(([x, y]) => [sx(x), sy(y)]);

const BLADES = [
  [23.5, 16, 22.25, 26.83],
  [19.75, 22.49, 9.75, 26.83],
  [12.25, 22.49, 3.5, 16],
  [8.5, 16, 9.75, 5.17],
  [12.25, 9.51, 22.25, 5.17],
  [19.75, 9.51, 28.5, 16],
].map(([a, b, c, d]) => [sx(a), sy(b), sx(c), sy(d)]);

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/** 0 = background, 1 = full logo stroke, with ~1px anti-aliasing. */
function logoCoverage(x, y) {
  const dCenter = Math.hypot(x - CENTER, y - CENTER);
  let d = Math.abs(dCenter - RADIUS);
  for (let i = 0; i < HEX.length; i++) {
    const [x1, y1] = HEX[i];
    const [x2, y2] = HEX[(i + 1) % HEX.length];
    d = Math.min(d, distToSegment(x, y, x1, y1, x2, y2));
  }
  for (const [x1, y1, x2, y2] of BLADES) {
    d = Math.min(d, distToSegment(x, y, x1, y1, x2, y2));
  }
  const half = STROKE / 2;
  if (d < half - 0.5) return 1;
  if (d > half + 0.5) return 0;
  return half + 0.5 - d;
}

function inRoundedSquare(x, y) {
  const r = 48; // corner radius at 256px
  const qx = Math.max(Math.abs(x - CENTER) - (CENTER - r), 0);
  const qy = Math.max(Math.abs(y - CENTER) - (CENTER - r), 0);
  return Math.hypot(qx, qy) <= r;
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
    if (!inRoundedSquare(x + 0.5, y + 0.5)) {
      pixels[i + 3] = 0; // transparent outside the rounded square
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
