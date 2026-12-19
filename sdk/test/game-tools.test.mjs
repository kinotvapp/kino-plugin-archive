import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fpsMeter, debugOverlay, world, box, circle, parseAtlas } from "../game/index.mjs";
import { decodePng, encodePng, packAtlas } from "../game/pack-atlas.mjs";

const TOOL = fileURLToPath(new URL("../game/pack-atlas.mjs", import.meta.url));
const solid = (w, h, r, g, b, a = 255) => { const d = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) d.set([r, g, b, a], i * 4); return { width: w, height: h, data: d }; };

test("fpsMeter: fps and percentiles from frame times", () => {
  const m = fpsMeter({ size: 10 });
  for (const dt of [10, 10, 10, 10, 10, 10, 10, 10, 10, 100]) m.frame(dt);
  const s = m.stats();
  assert.equal(s.p50, 10); assert.equal(s.p95, 100); assert.equal(Math.round(s.fps), Math.round(1000 / 19));
  assert.equal(s.max, 100);
  for (let i = 0; i < 10; i++) m.frame(16); // the ring forgets old samples
  assert.equal(m.stats().p95, 16);
});
test("fpsMeter: draw time and an empty meter", () => {
  let t = 0;
  const m = fpsMeter({ now: () => t });
  assert.equal(m.stats().fps, 0);
  m.drawStart(); t = 4; m.drawEnd();
  assert.equal(m.stats().drawMs, 4);
  const calls = []; m.draw({ fillRect() {}, fillText: (s) => calls.push(s), save() {}, restore() {} }, 2, 2);
  assert.ok(calls.length >= 1);
});

const fakeCtx = (over = {}) => { const calls = []; return new Proxy({ calls, ...over }, { get: (o, k) => k in o ? o[k] : (...a) => { calls.push(k); }, set: () => true }); };
test("debugOverlay: hidden does nothing, key toggles, shows colliders/bodies/pointers/rigid", () => {
  const w = world({ layers: [{ name: "a" }] });
  w.add({ x: 0, y: 0, w: 10, h: 10, solid: true, collider: box({ w: 10, h: 10 }), body: {}, vx: 5, vy: 0, contacts: {} });
  w.add({ x: 30, y: 0, w: 10, h: 10, collider: circle({ r: 5 }) });
  let rigidDrawn = 0;
  const o = debugOverlay({ world: w, rigid: { debugDraw: () => rigidDrawn++ }, pointers: { map: new Map([[1, { x: 5, y: 5, pressed: true }]]) }, camera: { x: 3, y: 4 } });
  const ctx = fakeCtx();
  o.draw(ctx);
  assert.equal(ctx.calls.length, 0);
  assert.equal(o.onKey("F3"), true); assert.equal(o.onKey("KeyA"), false); assert.equal(o.visible, true);
  o.draw(ctx);
  assert.ok(ctx.calls.includes("strokeRect") && ctx.calls.includes("arc") && ctx.calls.includes("translate"));
  assert.equal(rigidDrawn, 1);
  o.toggle(); assert.equal(o.visible, false);
});

test("PNG round trip RGBA, and gray/palette/RGB decode", () => {
  const img = solid(3, 2, 10, 20, 30, 200);
  img.data.set([1, 2, 3, 4], 4);
  const back = decodePng(encodePng(img));
  assert.equal(back.width, 3); assert.deepEqual([...back.data], [...img.data]);
});
const rawPng = (w, h, type, depth, rows, { interlace = 0, plte, trns } = {}) => {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), Buffer.from(d)]); const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); b.copy(o, 4); o.writeUInt32BE(crc(b), 8 + d.length); return o; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = depth; ih[9] = type; ih[12] = interlace;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), ...(plte ? [chunk("PLTE", plte)] : []), ...(trns ? [chunk("tRNS", trns)] : []), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", [])]);
};
test("decodePng: gray, gray+alpha, RGB, palette with tRNS, Paeth/Up/Sub/Avg filters", () => {
  assert.deepEqual([...decodePng(rawPng(2, 1, 0, 8, [0, 7, 9])).data], [7, 7, 7, 255, 9, 9, 9, 255]);
  assert.deepEqual([...decodePng(rawPng(1, 1, 4, 8, [0, 7, 50])).data], [7, 7, 7, 50]);
  assert.deepEqual([...decodePng(rawPng(1, 1, 2, 8, [0, 1, 2, 3])).data], [1, 2, 3, 255]);
  assert.deepEqual([...decodePng(rawPng(2, 1, 3, 8, [0, 1, 0], { plte: [9, 8, 7, 1, 2, 3], trns: [128] })).data], [1, 2, 3, 255, 9, 8, 7, 128]);
  // two rows, RGBA, Sub then Paeth
  const out = decodePng(rawPng(2, 2, 6, 8, [1, 10, 10, 10, 255, 5, 0, 0, 0, 4, 1, 1, 1, 1, 1, 1, 1, 1]));
  assert.deepEqual([...out.data.slice(0, 8)], [10, 10, 10, 255, 15, 10, 10, 255]);
  assert.deepEqual([...out.data.slice(8, 16)], [11, 11, 11, 0, 16, 12, 12, 1]);
});
test("decodePng refuses what it cannot read, clearly", () => {
  assert.throws(() => decodePng(rawPng(1, 1, 0, 16, [0, 0, 0])), /8-bit/);
  assert.throws(() => decodePng(rawPng(1, 1, 0, 8, [0, 0], { interlace: 1 })), /interlaced/);
  assert.throws(() => decodePng(Buffer.from("nope")), /not a PNG/);
});

const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
test("packAtlas places every rect inside the sheet without overlap; JSON loads with parseAtlas", () => {
  const imgs = [];
  for (let i = 0; i < 30; i++) imgs.push({ name: `s${String(i).padStart(2, "0")}.png`, ...solid(5 + ((i * 7) % 20), 4 + ((i * 11) % 25), i * 8, 0, 0) });
  const r = packAtlas(imgs, { padding: 2, pot: true });
  assert.ok((r.width & (r.width - 1)) === 0 && (r.height & (r.height - 1)) === 0);
  const a = parseAtlas(r.json);
  assert.equal(a.frames.length, 30);
  for (const f of a.frames) assert.ok(f.x >= 0 && f.y >= 0 && f.x + f.w <= r.width && f.y + f.h <= r.height);
  for (let i = 0; i < a.frames.length; i++) for (let j = i + 1; j < a.frames.length; j++) {
    const p = (f) => ({ x: f.x, y: f.y, w: f.w + 2, h: f.h + 2 }); // each rect owns padding on its right and bottom
    assert.ok(!overlap(p(a.frames[i]), p(a.frames[j])), "padding gap");
  }
  const src = imgs.find((i) => i.name === a.frames[3].name); // pixels land where the JSON says
  const f = a.frames[3], px = (f.y * r.width + f.x) * 4;
  assert.deepEqual([...r.data.slice(px, px + 4)], [...src.data.slice(0, 4)]);
});
test("packAtlas errors when nothing fits in maxSize", () => {
  assert.throws(() => packAtlas([{ name: "big.png", ...solid(40, 40, 0, 0, 0) }], { maxSize: 16 }), /do not fit/);
});
test("CLI packs a folder into sheet.png + sheet.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-"));
  writeFileSync(join(dir, "a.png"), encodePng(solid(8, 8, 255, 0, 0)));
  writeFileSync(join(dir, "b.png"), encodePng(solid(4, 6, 0, 255, 0)));
  const r = spawnSync(process.execPath, [TOOL, dir, "--out", join(dir, "sheet")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readdirSync(dir).includes("sheet.png"));
  const j = JSON.parse(readFileSync(join(dir, "sheet.json"), "utf8"));
  assert.deepEqual(Object.keys(j.frames).sort(), ["a.png", "b.png"]);
  assert.equal(decodePng(readFileSync(join(dir, "sheet.png"))).width, j.meta.size.w);
  assert.notEqual(spawnSync(process.execPath, [TOOL], { encoding: "utf8" }).status, 0);
});

test("decodePng: Up, Avg and Paeth filters at 1 and 3 bytes per pixel", () => {
  assert.deepEqual([...decodePng(rawPng(2, 2, 0, 8, [0, 10, 20, 2, 1, 2])).data.filter((_, i) => i % 4 === 0)], [10, 20, 11, 22]); // Up
  assert.deepEqual([...decodePng(rawPng(2, 2, 0, 8, [0, 10, 20, 3, 4, 4])).data.filter((_, i) => i % 4 === 0)], [10, 20, 9, 18]); // Avg: 4+(0+10)/2, 4+(9+20)/2
  assert.deepEqual([...decodePng(rawPng(2, 2, 0, 8, [0, 10, 20, 4, 1, 1])).data.filter((_, i) => i % 4 === 0)], [10, 20, 11, 21]); // Paeth bpp 1: a=0,b=10,c=0 -> b; a=11,b=20,c=10 -> b
  const rgb = decodePng(rawPng(2, 2, 2, 8, [0, 1, 2, 3, 4, 5, 6, 4, 1, 1, 1, 1, 1, 1]));
  assert.deepEqual([...rgb.data.slice(8, 16)], [2, 3, 4, 255, 5, 6, 7, 255]); // Paeth bpp 3
  const avg = decodePng(rawPng(2, 1, 2, 8, [3, 10, 10, 10, 2, 2, 2]));
  assert.deepEqual([...avg.data.slice(0, 8)], [10, 10, 10, 255, 7, 7, 7, 255]); // Avg bpp 3
});
test("decodePng: tRNS colour key and indexed low bit depth", () => {
  assert.deepEqual([...decodePng(rawPng(2, 1, 0, 8, [0, 7, 9], { trns: [0, 7] })).data], [7, 7, 7, 0, 9, 9, 9, 255]);
  assert.deepEqual([...decodePng(rawPng(2, 1, 2, 8, [0, 1, 2, 3, 4, 5, 6], { trns: [0, 1, 0, 2, 0, 3] })).data], [1, 2, 3, 0, 4, 5, 6, 255]);
  assert.throws(() => decodePng(rawPng(1, 1, 3, 4, [0, 0], { plte: [0, 0, 0] })), /4-bit indexed/);
});
test("debugOverlay: tiles branch and layer names", () => {
  const w = world({ layers: [{ name: "bg", order: 0 }, { name: "fg", order: 1, parallax: 2 }] });
  w.add({ x: 0, y: 0, collider: { type: "tiles", cols: 2, rows: 1, size: 8, solid: (c) => c === 1 } });
  assert.deepEqual(w.layers().map((l) => l.name), ["bg", "fg"]);
  const texts = [], rects = [];
  const ctx = fakeCtx({ fillText: (t) => texts.push(t), strokeRect: (...a) => rects.push(a) });
  debugOverlay({ world: w, visible: true }).draw(ctx);
  assert.deepEqual(rects, [[8, 0, 8, 8]]);
  assert.ok(texts.some((t) => t.includes("fg x2")));
});
test("CLI: second run does not pack its own output; option errors; duplicate names", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-")), out = join(dir, "sheet");
  writeFileSync(join(dir, "a.png"), encodePng(solid(8, 8, 255, 0, 0)));
  writeFileSync(join(dir, "b.png"), encodePng(solid(4, 6, 0, 255, 0)));
  const run = (...a) => spawnSync(process.execPath, [TOOL, ...a], { encoding: "utf8" });
  assert.equal(run(dir, "--out", out).status, 0);
  const first = readFileSync(out + ".json", "utf8");
  assert.equal(run(dir, "--out", out).status, 0);
  assert.equal(readFileSync(out + ".json", "utf8"), first);
  assert.match(run(dir, "--padding").stderr, /--padding needs a number/);
  assert.match(run(dir, "--max").stderr, /--max needs a number/);
  const sub = join(dir, "sub"); mkdirSync(sub); writeFileSync(join(sub, "a.png"), encodePng(solid(2, 2, 0, 0, 0)));
  assert.match(run(join(dir, "a.png"), join(sub, "a.png"), "--out", out).stderr, /two files are named a.png/);
});
test("packAtlas: --pot never exceeds maxSize", () => {
  assert.throws(() => packAtlas([{ name: "a.png", ...solid(40, 20, 0, 0, 0) }], { pot: true, maxSize: 48 }), /do not fit/);
});
