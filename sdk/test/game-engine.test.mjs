import test from "node:test";
import assert from "node:assert/strict";
import { loop, fitScreen, input, overlaps, records, parallax, loadAssets } from "../game/index.mjs";

const fakeKino = (device = { orientation: "landscape", width: 1920, height: 1080 }) => {
  const store = new Map(), h = {};
  return {
    store, h,
    app: { onPause: (f) => (h.pause = f), onResume: (f) => (h.resume = f), ready: async () => (h.ready = true) },
    input: { on: (f) => (h.input = f) },
    device: { ...device, onChange: (f) => (h.change = f) },
    storage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v) },
  };
};
const fakeLoop = (opts = {}) => {
  let cb = null, id = 0, pending = 0;
  const kino = fakeKino();
  const steps = [];
  const alphas = [];
  const l = loop({ update: (dt) => steps.push(dt), draw: (c, a) => alphas.push(a) },
    { kino, raf: (f) => { cb = f; pending = ++id; return pending; }, caf: () => { cb = null; }, ...opts });
  return { kino, steps, alphas, l, tick: (t) => { const f = cb; cb = null; f?.(t); }, scheduled: () => cb !== null };
};

test("loop runs fixed steps, caps a 1 s hitch at 5 and drops the backlog", () => {
  const f = fakeLoop();
  f.tick(0);
  f.tick(1000 / 60 * 2.5);
  assert.equal(f.steps.length, 2);
  assert.ok(Math.abs(f.alphas.at(-1) - 0.5) < 1e-9);
  f.steps.length = 0;
  f.tick(5000);
  assert.equal(f.steps.length, 5);
  assert.equal(f.alphas.at(-1), 0);
});

test("pause stops updates and resume restarts without a catch-up burst", () => {
  const f = fakeLoop();
  f.tick(0); f.tick(17);
  f.kino.h.pause();
  assert.equal(f.scheduled(), false);
  f.kino.h.resume();
  f.steps.length = 0;
  f.tick(100000); f.tick(100017);
  assert.equal(f.steps.length, 1);
  f.l.stop();
  assert.equal(f.scheduled(), false);
});

const canvas = () => ({ style: {}, getContext: () => ctx });
let ctx;
test("fitScreen integer letterboxes landscape and portrait", () => {
  ctx = {};
  const k = fakeKino();
  const c = canvas();
  const r = fitScreen(c, { landscape: { w: 320, h: 180 }, portrait: { w: 180, h: 320 }, mode: "integer" }, { kino: k });
  assert.deepEqual(r, { scale: 6, viewW: 320, viewH: 180, offsetX: 0, offsetY: 0 });
  assert.equal(ctx.imageSmoothingEnabled, false);
  k.h.change({ orientation: "portrait", width: 1080, height: 2400 });
  assert.deepEqual(r, { scale: 6, viewW: 180, viewH: 320, offsetX: 0, offsetY: 240 });
});

test("fitScreen fill grows the view at the same integer factor", () => {
  ctx = {};
  const r = fitScreen(canvas(), { landscape: { w: 320, h: 180 }, portrait: { w: 180, h: 320 }, mode: "fill" },
    { kino: fakeKino({ orientation: "landscape", width: 2400, height: 1080 }) });
  assert.equal(r.scale, 6);
  assert.equal(r.viewW, 400);
  assert.equal(r.viewH, 180);
  assert.equal(r.offsetX, 0);
});

test("fitScreen picks the integer factor in device pixels at dpr 2 and 2.625", () => {
  const spec = { landscape: { w: 320, h: 180 }, portrait: { w: 180, h: 320 }, mode: "integer" };
  ctx = { setTransform(...a) { this.t = a; } };
  const c = canvas();
  let r = fitScreen(c, spec, { kino: fakeKino({ orientation: "landscape", width: 960, height: 540, dpr: 2 }) });
  assert.deepEqual(r, { scale: 6, viewW: 320, viewH: 180, offsetX: 0, offsetY: 0 });
  assert.equal(c.width, 1920);
  assert.equal(c.style.width, "960px");
  assert.deepEqual(ctx.t, [6, 0, 0, 6, 0, 0]);
  r = fitScreen(c, spec, { kino: fakeKino({ orientation: "portrait", width: 411, height: 914, dpr: 2.625 }) });
  assert.equal(r.scale, 5); // 1078.9 x 2399 device px -> min(5.99, 7.5)
  assert.equal(c.width, 900);
  assert.equal(c.style.width, 900 / 2.625 + "px");
  assert.equal(r.offsetX, Math.floor((411 * 2.625 - 900) / 2));
});

test("overlaps: edge touching is false", () => {
  assert.equal(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), false);
  assert.equal(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 9, y: 9, w: 5, h: 5 }), true);
});

test("records keeps the top 10 sorted and survives a reload", async () => {
  const k = fakeKino();
  const r = records("kit.records", 10, { kino: k });
  for (let i = 1; i <= 12; i++) await r.add(i * 10);
  assert.equal(await r.add(5), 0);
  assert.equal(await r.add(65), 7);
  const again = await records("kit.records", 10, { kino: k }).top();
  assert.equal(again.length, 10);
  assert.deepEqual(again.slice(0, 3), [120, 110, 100]);
});

test("input: pressed lasts one frame, held until up, tap counts as ok", () => {
  const k = fakeKino(), i = input({ kino: k });
  k.h.input({ type: "down", key: "left", source: "remote" });
  assert.equal(i.pressed("left"), true);
  i.endFrame();
  assert.equal(i.pressed("left"), false);
  assert.equal(i.held("left"), true);
  k.h.input({ type: "up", key: "left", source: "remote" });
  assert.equal(i.released("left"), true);
  assert.equal(i.held("left"), false);
  k.h.input({ type: "tap", x: 3, y: 4, source: "touch" });
  assert.equal(i.pressed("ok"), true);
  assert.deepEqual(i.tapped(), { x: 3, y: 4 });
  k.h.input({ type: "swipe", dir: "up", source: "touch" });
  assert.equal(i.swiped("up"), true);
});

test("parallax tiles with wraparound", () => {
  const calls = [];
  parallax([{ sheetOrImage: { width: 100, height: 50 }, factor: 0.5 }])
    .draw({ drawImage: (_, x) => calls.push(x) }, { x: 40, y: 0 }, 250, 50);
  assert.deepEqual(calls, [-20, 80, 180]);
});

test("loadAssets loads, reports progress and calls kino.app.ready", async () => {
  const k = fakeKino(), prog = [];
  const a = await loadAssets({ images: { bg: "bg.png" }, sheets: { hero: "hero.png" } }, (d, t) => prog.push([d, t]),
    { kino: k, loadImage: async () => ({ width: 8, height: 8 }) });
  assert.equal(a.images.bg.width, 8);
  assert.equal(a.sheets.hero.frames.length, 1);
  assert.deepEqual(prog.at(-1), [2, 2]);
  assert.equal(k.h.ready, true);
});

test("loadAssets passes maxTextureSize to Sheet", async () => {
  await assert.rejects(loadAssets({ sheets: { big: "big.png" } }, null,
    { kino: fakeKino(), maxTextureSize: 512, loadImage: async () => ({ width: 1024, height: 8 }) }));
  const a = await loadAssets({ sheets: { ok: "ok.png" } }, null,
    { kino: fakeKino(), maxTextureSize: 512, loadImage: async () => ({ width: 256, height: 8 }) });
  assert.ok(a.sheets.ok);
});
