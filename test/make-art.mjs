// Makes the two kinds of picture the screen draws from data: URLs (no files to ship): the dark gradient under the carousel's
// text and the outlined numbers 1 to 10 of the Top 10 row. Run `node test/make-art.mjs` and paste the result into plugin.js
// (the ART block). Plain PNG writing, no dependencies. Colours: the plugin's own theme (kino-plugin.json).
import { deflateSync } from "node:zlib";

const BG = [0x0f, 0x0d, 0x09]; // theme.background
const LINE = [0xe0, 0xa0, 0x30]; // theme.accent

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, "ascii"); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
const uri = (b) => "data:image/png;base64," + b.toString("base64");

// The scrim: transparent at the top, the background colour at the bottom. It is VERY wide on purpose: an Image with fit "cover"
// scales the picture until it fills the box and crops the rest, so a narrow picture would be enlarged by width and only its
// middle band (a flat tint with a hard top edge) would show. Wider than any box (aspect 25:1 against 8:1 at most), it is scaled
// by height and every row of the gradient is seen.
function scrim() {
  const w = 1600, h = 64, px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = y / (h - 1), a = Math.round(255 * Math.min(1, Math.pow(t, 1.6) * 1.02));
    px.set([...BG, a], (y * w + x) * 4);
  }
  return uri(png(w, h, px));
}

// Digits as centre lines in a 1 x 1 box (y down); the stroke is drawn thick and only its outline is painted.
const arc = (cx, cy, rx, ry, a0, a1, n = 24) => Array.from({ length: n + 1 }, (_, i) => { const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180; return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)]; });
const six = [[0.8, 0], [0.45, 0.15], [0.18, 0.5], ...arc(0.5, 0.7, 0.36, 0.3, 180, 540)];
const DIGITS = {
  0: [arc(0.5, 0.5, 0.36, 0.5, 0, 360, 40)],
  1: [[[0.2, 0.22], [0.6, 0], [0.6, 1]]],
  2: [[...arc(0.5, 0.27, 0.32, 0.27, 180, 400), [0.12, 1], [0.88, 1]]],
  3: [[...arc(0.48, 0.26, 0.3, 0.24, 210, 450), ...arc(0.48, 0.74, 0.34, 0.26, 270, 510)]],
  4: [[[0.72, 1], [0.72, 0], [0.08, 0.7], [0.95, 0.7]]],
  5: [[[0.85, 0], [0.22, 0], [0.2, 0.46], ...arc(0.48, 0.71, 0.38, 0.29, 245, 495)]],
  6: [six],
  7: [[[0.1, 0], [0.9, 0], [0.4, 1]]],
  8: [arc(0.5, 0.26, 0.28, 0.24, 0, 360, 36), arc(0.5, 0.74, 0.34, 0.27, 0, 360, 36)],
  9: [six.map(([x, y]) => [1 - x, 1 - y])],
};
const BOX_W = 64, BOX_H = 100, M = 14, STROKE = 9, EDGE = 3;
const dist = (px, py, line) => { let best = Infinity; for (let i = 0; i + 1 < line.length; i++) { const [ax, ay] = line[i], [bx, by] = line[i + 1]; const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)); best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy)); } return best; };
function number(n) {
  const digits = String(n).split("").map(Number);
  const w = digits.length * BOX_W + (digits.length - 1) * 10 + 2 * M, h = BOX_H + 2 * M;
  const lines = digits.flatMap((d, k) => DIGITS[d].map((l) => l.map(([x, y]) => [M + k * (BOX_W + 10) + x * BOX_W, M + y * BOX_H])));
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let inside = 0, edge = 0; // 3 x 3 samples per pixel: smooth edges
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const d = Math.min(...lines.map((l) => dist(x + (sx + 0.5) / 3, y + (sy + 0.5) / 3, l)));
      if (d <= STROKE) inside++;
      if (Math.abs(d - STROKE) <= EDGE / 2) edge++;
    }
    const a = inside / 9, e = Math.min(1, edge / 9 * 1.5);
    const mix = (i) => Math.round(BG[i] * (1 - e) + LINE[i] * e);
    px.set([mix(0), mix(1), mix(2), Math.round(255 * Math.max(a, e))], (y * w + x) * 4);
  }
  return { url: uri(png(w, h, px)), aspect: `${w}:${h}` };
}
const out = { scrim: scrim(), numbers: Array.from({ length: 10 }, (_, i) => number(i + 1)) };
process.stdout.write(JSON.stringify(out));
