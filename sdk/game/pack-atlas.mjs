#!/usr/bin/env node
// Packs loose PNGs into one sheet + a TexturePacker-style hash JSON that Sheet.fromAtlas reads (MIT, node:zlib only).
//   node sdk/game/pack-atlas.mjs <dir | a.png b.png ...> [--out game/sprites/sheet] [--padding 1] [--pot] [--max 4096]
// Reads 8-bit grayscale / gray+alpha / RGB / RGBA / palette PNGs, not interlaced; anything else is refused with a message.
// Tooling only: it is never copied into a game (init skips it like build-files.mjs).
import { deflateSync, inflateSync } from "node:zlib";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** PNG bytes -> { width, height, data: RGBA Uint8Array }. */
export function decodePng(buf) {
  buf = Buffer.from(buf);
  if (buf.length < 33 || SIG.some((b, i) => buf[i] !== b)) throw new Error("not a PNG file");
  let w = 0, h = 0, depth = 0, type = 0, plte = null, trns = null;
  const idat = [];
  for (let p = 8; p + 8 <= buf.length;) {
    const len = buf.readUInt32BE(p), t = buf.toString("latin1", p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; if (d[12]) throw new Error("interlaced PNGs are not supported: export without interlacing (Adam7)"); }
    else if (t === "PLTE") plte = d; else if (t === "tRNS") trns = d; else if (t === "IDAT") idat.push(d); else if (t === "IEND") break;
    p += 12 + len;
  }
  if (depth !== 8) throw new Error(type === 3 ? `only 8-bit PNGs are supported (this is a ${depth}-bit indexed PNG): convert it to RGBA or an 8-bit palette` : `only 8-bit PNGs are supported (this one is ${depth}-bit): re-export as 8 bits per channel`);
  if (!CHANNELS[type]) throw new Error(`unsupported PNG color type ${type}`);
  if (type === 3 && !plte) throw new Error("palette PNG without a PLTE chunk");
  const bpp = CHANNELS[type], stride = w * bpp, raw = inflateSync(Buffer.concat(idat));
  if (raw.length < h * (stride + 1)) throw new Error("PNG pixel data is truncated");
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], o = y * stride, up = o - stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? px[o + i - bpp] : 0, b = y ? px[up + i] : 0, c = y && i >= bpp ? px[up + i - bpp] : 0;
      let v;
      if (f === 0) v = x; else if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      else throw new Error(`bad PNG filter ${f}`);
      px[o + i] = v & 255;
    }
  }
  const data = new Uint8Array(w * h * 4);
  // tRNS colour key (gray: one 16-bit sample, RGB: three; the low byte is the 8-bit value)
  const key = trns && type === 0 && trns.length >= 2 ? [trns[1]] : trns && type === 2 && trns.length >= 6 ? [trns[1], trns[3], trns[5]] : null;
  for (let i = 0, n = w * h; i < n; i++) {
    const s = i * bpp, d = i * 4;
    let r, g, b, a = 255;
    if (type === 6) { r = px[s]; g = px[s + 1]; b = px[s + 2]; a = px[s + 3]; }
    else if (type === 2) { r = px[s]; g = px[s + 1]; b = px[s + 2]; }
    else if (type === 0) r = g = b = px[s];
    else if (type === 4) { r = g = b = px[s]; a = px[s + 1]; }
    else { const k = px[s]; r = plte[k * 3]; g = plte[k * 3 + 1]; b = plte[k * 3 + 2]; if (trns && k < trns.length) a = trns[k]; }
    if (key && r === key[0] && (type === 0 || (g === key[1] && b === key[2]))) a = 0;
    data[d] = r; data[d + 1] = g; data[d + 2] = b; data[d + 3] = a;
  }
  return { width: w, height: h, data };
}

/** { width, height, data: RGBA } -> PNG bytes (8-bit RGBA, unfiltered rows). */
export function encodePng({ width, height, data }) {
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t, "latin1"), d]), o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); b.copy(o, 4); o.writeUInt32BE(crc32(b), 8 + d.length); return o; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(width, 0); ih.writeUInt32BE(height, 4); ih[8] = 8; ih[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from(SIG), chunk("IHDR", ih), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Max-rects, best-short-side-fit. Returns [{x,y}] in input order, or null when something does not fit in W x H.
function maxRects(sizes, W, H) {
  let free = [{ x: 0, y: 0, w: W, h: H }];
  const out = new Array(sizes.length);
  const order = sizes.map((_, i) => i).sort((a, b) => Math.max(sizes[b].w, sizes[b].h) - Math.max(sizes[a].w, sizes[a].h) || b - a);
  for (const i of order) {
    const { w, h } = sizes[i];
    let best = null, bs = Infinity, bl = Infinity;
    for (const f of free) if (w <= f.w && h <= f.h) {
      const s = Math.min(f.w - w, f.h - h), l = Math.max(f.w - w, f.h - h);
      if (s < bs || (s === bs && l < bl)) { best = f; bs = s; bl = l; }
    }
    if (!best) return null;
    const r = { x: best.x, y: best.y, w, h };
    out[i] = { x: r.x, y: r.y };
    const next = [];
    for (const f of free) {
      if (r.x >= f.x + f.w || r.x + r.w <= f.x || r.y >= f.y + f.h || r.y + r.h <= f.y) { next.push(f); continue; }
      if (r.x > f.x) next.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h });
      if (r.x + r.w < f.x + f.w) next.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - r.x - r.w, h: f.h });
      if (r.y > f.y) next.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y });
      if (r.y + r.h < f.y + f.h) next.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - r.y - r.h });
    }
    free = next.filter((a, ai) => !next.some((b, bi) => bi !== ai && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h && (bi < ai || a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h)));
  }
  return out;
}
const pow2 = (n) => { let p = 1; while (p < n) p *= 2; return p; };

/**
 * images: [{ name, width, height, data(RGBA) }]; o: { padding = 1, pot = false, maxSize = 4096, image = "sheet.png" }.
 * -> { width, height, data, json } where json is TexturePacker hash format (frames keyed by name, sorted by name).
 */
export function packAtlas(images, { padding = 1, pot = false, maxSize = 4096, image = "sheet.png" } = {}) {
  const imgs = [...images].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!imgs.length) throw new Error("no images to pack");
  const sizes = imgs.map((i) => ({ w: i.width + padding, h: i.height + padding }));
  const area = sizes.reduce((s, r) => s + r.w * r.h, 0), widest = Math.max(...sizes.map((s) => s.w)), tallest = Math.max(...sizes.map((s) => s.h));
  const fit = (n) => (pot ? pow2(n) : n);
  let W = fit(Math.max(widest, Math.ceil(Math.sqrt(area)))), H = fit(Math.max(tallest, Math.ceil(area / W)));
  let pos = null;
  for (;;) {
    if (W > maxSize + padding || H > maxSize + padding) throw new Error(`images do not fit in ${maxSize}x${maxSize}: raise --max or use smaller images`);
    if ((pos = maxRects(sizes, W, H))) break;
    if (W <= H) W = fit(W + (pot ? 1 : Math.ceil(W / 8))); else H = fit(H + (pot ? 1 : Math.ceil(H / 8)));
  }
  // The right/bottom padding strip of the last row/column is not needed: the sheet is the used extent.
  let uw = 0, uh = 0;
  imgs.forEach((im, i) => { uw = Math.max(uw, pos[i].x + im.width); uh = Math.max(uh, pos[i].y + im.height); });
  const width = fit(uw), height = fit(uh);
  if (width > maxSize || height > maxSize) throw new Error(`images do not fit in ${maxSize}x${maxSize} (power-of-two sheet would be ${width}x${height}): raise --max or use smaller images`);
  const data = new Uint8Array(width * height * 4), frames = {};
  imgs.forEach((im, i) => {
    const { x, y } = pos[i];
    for (let r = 0; r < im.height; r++) data.set(im.data.subarray(r * im.width * 4, (r + 1) * im.width * 4), ((y + r) * width + x) * 4);
    frames[im.name] = { frame: { x, y, w: im.width, h: im.height }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: im.width, h: im.height }, sourceSize: { w: im.width, h: im.height } };
  });
  return { width, height, data, json: { frames, meta: { app: "kino-pack-atlas", image, format: "RGBA8888", size: { w: width, h: height }, scale: "1" } } };
}

function cli(argv) {
  const paths = [], o = {};
  const num = (flag, v) => { const n = Number(v); if (v === undefined || v === "" || !Number.isFinite(n) || n < 0) throw new Error(`${flag} needs a number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") { o.out = argv[++i]; if (!o.out) throw new Error("--out needs a path"); } else if (a === "--padding") o.padding = num(a, argv[++i]); else if (a === "--max") o.maxSize = num(a, argv[++i]); else if (a === "--pot") o.pot = true;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else paths.push(a);
  }
  const out = o.out || "sheet", sheetPng = basename(out) + ".png", mine = resolve(out + ".png");
  const files = [];
  for (const a of paths) {
    if (statSync(a).isDirectory()) for (const f of readdirSync(a).sort()) { if (f.toLowerCase().endsWith(".png") && resolve(a, f) !== mine) files.push(join(a, f)); }
    else if (resolve(a) !== mine) files.push(a);
  }
  if (!files.length) throw new Error("usage: node pack-atlas.mjs <dir | a.png b.png ...> [--out sheet] [--padding 1] [--pot] [--max 4096]");
  const seen = new Map();
  for (const f of files) { const n = basename(f); if (seen.has(n)) throw new Error(`two files are named ${n}: ${seen.get(n)} and ${f}`); seen.set(n, f); }
  const imgs = files.map((f) => { try { return { name: basename(f), ...decodePng(readFileSync(f)) }; } catch (e) { throw new Error(`${f}: ${e.message}`); } });
  const r = packAtlas(imgs, { padding: o.padding, pot: o.pot, maxSize: o.maxSize, image: sheetPng });
  writeFileSync(out + ".png", encodePng(r));
  writeFileSync(out + ".json", JSON.stringify(r.json, null, 2) + "\n");
  console.log(`${imgs.length} images -> ${out}.png (${r.width}x${r.height}) + ${out}.json`);
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try { cli(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }
}
