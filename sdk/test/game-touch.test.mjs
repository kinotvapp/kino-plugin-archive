import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pointers, joystick, touchButton, input, menu, slider, loop, sound, records, world, box, Sheet, parseAtlas, scenes } from "../game/index.mjs";

// A tiny EventTarget with the pointer-capture calls the kit makes.
const fakeTarget = () => {
  const h = {};
  return {
    style: {}, captured: [], h,
    addEventListener(t, f) { (h[t] ||= []).push(f); },
    removeEventListener(t, f) { h[t] = (h[t] || []).filter((x) => x !== f); },
    setPointerCapture(id) { this.captured.push(id); },
    releasePointerCapture() {},
    fire(t, e) { for (const f of [...(h[t] || [])]) f({ preventDefault() {}, pointerType: "touch", ...e }); },
  };
};
const fakeKino = () => {
  const hs = [], pause = [], resume = [];
  return {
    hs, pause, resume, unsub: 0,
    input: { on: (f) => hs.push(f) },
    app: { onPause: (f) => { pause.push(f); return () => { kino.unsub++; }; }, onResume: (f) => { resume.push(f); return () => { kino.unsub++; }; } },
    device: { dpr: 1 },
    storage: { m: new Map(), get: async (k) => { await new Promise((r) => setTimeout(r, 2)); return kino.storage.m.get(k) ?? null; }, set: async (k, v) => void kino.storage.m.set(k, v) },
  };
};
let kino;
const mkKino = () => (kino = fakeKino());
const emit = (k, e) => k.hs.forEach((f) => f(e));
const down = (t, id, x, y, type = "touch") => t.fire("pointerdown", { pointerId: id, clientX: x, clientY: y, pointerType: type });
const move = (t, id, x, y, type = "touch") => t.fire("pointermove", { pointerId: id, clientX: x, clientY: y, pointerType: type });
const up = (t, id, x, y, type = "touch") => t.fire("pointerup", { pointerId: id, clientX: x, clientY: y, pointerType: type });

test("pointers: two touches tracked independently and released by id; capture and touch-action set", () => {
  const t = fakeTarget(), p = pointers({ target: t });
  assert.equal(t.style.touchAction, "none");
  down(t, 1, 10, 20); down(t, 2, 300, 40);
  assert.deepEqual(t.captured, [1, 2]);
  assert.equal(p.map.size, 2);
  move(t, 2, 310, 45);
  assert.deepEqual([p.map.get(2).x, p.map.get(2).y, p.map.get(2).startX, p.map.get(1).x], [310, 45, 300, 10]);
  assert.equal(p.map.get(1).pressed, true);
  assert.equal(p.map.get(1).type, "touch");
  up(t, 1, 10, 20);
  assert.deepEqual([...p.map.keys()], [2]);
  assert.equal(p.map.get(2).pressed, true);
});

test("pointers: callbacks, toLogical, mouse hover, cancel and dispose", () => {
  const t = fakeTarget(), ev = [], p = pointers({ target: t, toLogical: (x, y) => ({ x: x / 2, y: y / 2 }) });
  p.onDown((q) => ev.push(["d", q.id, q.x])); p.onMove((q) => ev.push(["m", q.id, q.x])); p.onUp((q) => ev.push(["u", q.id]));
  move(t, 9, 100, 100, "mouse");
  assert.equal(p.map.get(9).pressed, false);
  down(t, 9, 100, 100, "mouse"); move(t, 9, 120, 100, "mouse"); up(t, 9, 120, 100, "mouse");
  assert.deepEqual(ev.map((e) => e[0]), ["m", "d", "m", "u"]);
  assert.equal(ev[0][2], 50);
  down(t, 4, 0, 0); t.fire("pointercancel", { pointerId: 4 });
  assert.equal(p.map.has(4), false);
  p.dispose();
  down(t, 5, 0, 0);
  assert.equal(p.map.has(5), false);
});

test("joystick: 50% right gives dx 0.5, the deadzone gives 0, release clears", () => {
  const t = fakeTarget(), p = pointers({ target: t }), j = joystick({ pointers: p, x: 100, y: 300, radius: 50 });
  down(t, 1, 100, 300); move(t, 1, 125, 300);
  assert.ok(Math.abs(j.dx - 0.5) < 1e-9 && j.dy === 0 && j.active && Math.abs(j.strength - 0.5) < 1e-9 && j.angle === 0);
  move(t, 1, 103, 300);
  assert.deepEqual([j.dx, j.dy, j.strength], [0, 0, 0]);
  move(t, 1, 400, 300); // clamped to the radius
  assert.equal(j.dx, 1);
  up(t, 1, 400, 300);
  assert.deepEqual([j.dx, j.dy, j.active], [0, 0, false]);
});

test("joystick: a floating stick appears under the thumb in its half and ignores the other half", () => {
  const t = fakeTarget(), p = pointers({ target: t }), j = joystick({ pointers: p, side: "left", viewW: 800, y: 300, x: 0, radius: 40 });
  down(t, 1, 600, 150);
  assert.equal(j.active, false);
  down(t, 2, 200, 150);
  assert.deepEqual([j.x, j.y, j.active], [200, 150, true]);
  move(t, 2, 220, 150);
  assert.ok(Math.abs(j.dx - 0.5) < 1e-9);
});

test("touchButton feeds input() pressed/held/released like a key", () => {
  mkKino();
  const t = fakeTarget(), p = pointers({ target: t }), i = input({ kino, pointers: p });
  touchButton({ input: i, x: 700, y: 300, r: 40, label: "A", key: "a" });
  down(t, 1, 710, 300);
  assert.ok(i.pressed("a") && i.held("a"));
  i.endFrame();
  assert.ok(!i.pressed("a") && i.held("a"));
  up(t, 1, 710, 300);
  assert.ok(i.released("a") && !i.held("a"));
  down(t, 2, 100, 100); // outside
  assert.ok(!i.held("a"));
});

test("on-screen controls hide once the last input came from a remote and come back on a touch", () => {
  mkKino();
  const t = fakeTarget(), p = pointers({ target: t }), i = input({ kino, pointers: p });
  const b = touchButton({ input: i, x: 50, y: 50, r: 40, key: "a" });
  assert.equal(b.visible, true);
  emit(kino, { type: "down", key: "left", source: "remote" });
  assert.equal(b.visible, false);
  const calls = [], ctx = new Proxy({}, { get: (_, n) => () => calls.push(n) });
  b.draw(ctx);
  assert.deepEqual(calls, []); // hidden: nothing drawn
  down(t, 1, 50, 50); // touching brings it back and the touch counts
  assert.ok(b.visible && i.held("a"));
});

test("input().joystick() merges arrow keys and the virtual stick; pointer is the primary pointer", () => {
  mkKino();
  const t = fakeTarget(), p = pointers({ target: t }), i = input({ kino, pointers: p });
  const j = joystick({ input: i, x: 100, y: 300, radius: 50 });
  assert.deepEqual(i.joystick(), { dx: 0, dy: 0 });
  emit(kino, { type: "down", key: "left", source: "keyboard" });
  assert.deepEqual(i.joystick(), { dx: -1, dy: 0 });
  down(t, 1, 100, 300); move(t, 1, 125, 330);
  const v = i.joystick();
  assert.ok(Math.abs(v.dx - -0.5) < 1e-9 && v.dy > 0);
  emit(kino, { type: "up", key: "left", source: "keyboard" });
  emit(kino, { type: "down", key: "right", source: "keyboard" });
  assert.equal(i.joystick().dx, 1); // 1 + 0.5 clamps
  assert.equal(i.pointer.pressed, true);
  assert.equal(i.pointer.x, 125);
  up(t, 1, 125, 330);
  assert.equal(i.pointer.pressed, false);
  assert.ok(j);
});

test("input() drops Kino's tap and swipe from a finger a touch control claimed: while it is down and 400 ms after its up", () => {
  mkKino();
  let now = 1000;
  const t = fakeTarget(), p = pointers({ target: t }), i = input({ kino, pointers: p, now: () => now });
  joystick({ input: i, x: 100, y: 300, radius: 50 });
  down(t, 1, 100, 300);
  emit(kino, { type: "tap", x: 100, y: 300, source: "touch" }); // Kino's tap may arrive before the DOM pointerup
  assert.equal(i.pressed("ok"), false);
  assert.equal(i.tapped(), null);
  up(t, 1, 100, 300);
  now += 399;
  emit(kino, { type: "swipe", dir: "left", source: "touch" });
  emit(kino, { type: "tap", x: 100, y: 300, source: "touch" });
  assert.equal(i.swiped("left"), false);
  assert.equal(i.pressed("ok"), false);
  now += 2;
  emit(kino, { type: "tap", x: 400, y: 100, source: "touch" }); // a later tap elsewhere is the person's again
  assert.equal(i.pressed("ok"), true);
  assert.deepEqual(i.tapped(), { x: 400, y: 100 });
  i.endFrame();
  down(t, 2, 600, 100); up(t, 2, 600, 100); // an unclaimed finger never mutes the next tap
  emit(kino, { type: "tap", x: 600, y: 100, source: "touch" });
  assert.equal(i.pressed("ok"), true);
  emit(kino, { type: "down", key: "ok", source: "remote" }); // keys are never filtered
  assert.equal(i.held("ok"), true);
});

test("input({ auto: false }) listens to nothing: the game routes events through feed(), so a dialogue can keep them", () => {
  mkKino();
  const i = input({ kino, auto: false });
  assert.equal(kino.hs.length, 0);
  emit(kino, { type: "down", key: "ok", source: "remote" });
  assert.equal(i.pressed("ok"), false);
  i.feed({ type: "down", key: "ok", source: "remote" });
  assert.equal(i.pressed("ok"), true);
  assert.equal(i.source, "remote");
});

const ctxFake = () => {
  const c = { measureText: (s) => ({ width: String(s).length * 10 }) };
  for (const m of ["save", "restore", "translate", "scale", "strokeRect", "drawImage", "beginPath", "rect", "fill", "stroke", "fillRect", "fillText"]) c[m] = () => {};
  return c;
};

test("menu slider follows a touch drag continuously", () => {
  mkKino();
  const t = fakeTarget(), p = pointers({ target: t }), got = [];
  const m = menu({ layout: "column", pointers: p, kino });
  const s = m.add(slider("Vol", { min: 0, max: 10, step: 1, value: 0 }, (v) => got.push(v)));
  m.draw(ctxFake(), 1920, 1080);
  const at = (f) => s.x + 12 + (s.w - 24) * f, y = s.y + s.h / 2;
  down(t, 1, at(0.3), y);
  move(t, 1, at(0.5), y); move(t, 1, at(0.8), y);
  move(t, 1, at(0.8), y + 400); // leaving the box vertically keeps dragging
  assert.deepEqual(got, [3, 5, 8]);
  up(t, 1, at(0.8), y);
  move(t, 1, at(0.1), y);
  assert.deepEqual(got, [3, 5, 8]);
});

// ---- folded minors ----
const ent = (o) => ({ x: 0, y: 0, w: 10, h: 10, collider: box({ w: 10, h: 10 }), ...o });

test("world.overlapping honours masks and tolerates entities without a collider", () => {
  const w = world({ layers: [] });
  const a = w.add(ent({ group: "p", collidesWith: ["e"] }));
  const b = w.add(ent({ group: "wall", collidesWith: ["x"] }));
  const c = w.add(ent({ group: "e", collidesWith: ["p"] }));
  const bare = w.add({ x: 0, y: 0, w: 10, h: 10 });
  assert.deepEqual(w.overlapping(a), [c]);
  assert.deepEqual(w.overlapping(bare), []);
  assert.ok(!w.overlapping(c).includes(bare));
  assert.ok(b);
});

test("world.raycast can exclude the shooter", () => {
  const w = world({ layers: [] });
  const me = w.add(ent({ solid: true, group: "p" }));
  const wall = w.add(ent({ x: 50, solid: true, group: "w" }));
  assert.equal(w.raycast(5, 5, "right", 100).entity, me);
  assert.equal(w.raycast(5, 5, "right", 100, undefined, me).entity, wall);
});

test("world.draw allocates no arrays per frame and y-sorts by y + h on request", () => {
  const order = [];
  const sp = (n) => ({ draw: () => order.push(n) });
  const mk = (opt) => {
    const w = world({ layers: [{ name: "a", order: 1 }, { name: "b", order: 0 }], ...opt });
    w.add({ layer: "a", x: 0, y: 0, w: 10, h: 100, sprite: sp("tall") });
    w.add({ layer: "a", x: 0, y: 50, w: 10, h: 10, sprite: sp("short") });
    w.add({ layer: "b", x: 0, y: 0, w: 10, h: 10, sprite: sp("back") });
    return w;
  };
  const ctx = ctxFake();
  mk().draw(ctx);
  assert.deepEqual(order, ["back", "tall", "short"]);
  order.length = 0;
  const w = mk({ ySort: "bottom" });
  w.draw(ctx); order.length = 0; // the first draw builds the layer order once
  const names = ["filter", "map", "slice", "sort"], orig = {}, calls = [];
  for (const n of names) { orig[n] = Array.prototype[n]; Array.prototype[n] = function (...a) { calls.push(n); return orig[n].apply(this, a); }; }
  try { w.draw(ctx); w.draw(ctx); } finally { for (const n of names) Array.prototype[n] = orig[n]; }
  assert.deepEqual(calls, []);
  assert.deepEqual(order.slice(0, 3), ["back", "short", "tall"]);
});

test("sprites: per-frame hitbox slice keys, frame names kept, rotated non-square frames, loose frames load in parallel", async () => {
  const hit = (frame, x) => ({ frame, bounds: { x, y: 1, w: 5, h: 6 } });
  const a = parseAtlas({
    frames: [{ filename: "run_0", frame: { x: 0, y: 0, w: 8, h: 8 } }, { filename: "run_1", frame: { x: 8, y: 0, w: 8, h: 8 } }, { filename: "run_2", frame: { x: 16, y: 0, w: 8, h: 8 } }],
    meta: { slices: [{ name: "hitbox", keys: [hit(0, 1), hit(2, 3)] }] },
  });
  const s = new Sheet(null, a.frames, a.anims, a.slices);
  assert.deepEqual([s.hitbox(0).x, s.hitbox(1).x, s.hitbox(2).x], [1, 1, 3]);
  assert.deepEqual(a.frames.map((f) => f.name), ["run_0", "run_1", "run_2"]);
  assert.deepEqual(parseAtlas({ frames: { "idle.png": { frame: { x: 0, y: 0, w: 4, h: 4 } } } }).frames[0].name, "idle.png");

  // stored rotated 90 deg clockwise: the stored rect is 10 wide and 20 tall, the sprite is 20 x 10
  const calls = [], ctx = { globalAlpha: 1 };
  for (const m of ["save", "restore", "translate", "scale", "rotate", "drawImage"]) ctx[m] = (...x) => calls.push([m, ...x]);
  const rs = new Sheet({}, [{ x: 5, y: 6, w: 10, h: 20, rotated: true, sourceW: 20, sourceH: 10, offX: 0, offY: 0, durationMs: 100 }]);
  rs.drawFrame(ctx, 0, 100, 50, { flipX: false, flipY: false, alpha: 1, originX: 0, originY: 0, scale: 1 });
  assert.deepEqual(calls.filter((c) => c[0] !== "save" && c[0] !== "restore" && c[0] !== "scale"), [
    ["translate", 100, 50], ["translate", 0, 10], ["rotate", -Math.PI / 2], ["drawImage", {}, 5, 6, 10, 20, 0, 0, 10, 20],
  ]);

  let live = 0, peak = 0;
  const loadImage = async () => { peak = Math.max(peak, ++live); await new Promise((r) => setTimeout(r, 5)); live--; return { width: 4, height: 4 }; };
  const sh = await Sheet.fromFrames(["a", "b", "c"], { loadImage });
  assert.equal(sh.frames.length, 3);
  assert.equal(peak, 3);
});

test("records.add is serialised: concurrent adds keep both scores", async () => {
  mkKino();
  const r = records("k", 10, { kino });
  const [r1, r2] = await Promise.all([r.add(5), r.add(9)]);
  assert.deepEqual(await r.top(), [9, 5]);
  assert.deepEqual([r1, r2], [1, 1]);
});

test("audio is suspended on pause and resumed on resume; loop.stop unregisters its handlers", () => {
  mkKino();
  const log = [], audio = { suspend: () => log.push("s"), resume: () => log.push("r"), decodeAudioData: async () => ({}), createBufferSource() {}, destination: {} };
  sound({}, { kino, audio });
  kino.pause.forEach((f) => f()); kino.resume.forEach((f) => f());
  assert.deepEqual(log, ["s", "r"]);
  const l = loop({ update() {}, draw() {} }, { kino, raf: () => 1, caf: () => {}, now: () => 0 });
  const before = kino.unsub;
  l.stop();
  assert.equal(kino.unsub, before + 2);
});

const sceneSpy = (name, log) => ({ enter: () => log.push(name + ":enter"), exit: () => log.push(name + ":exit"), update() {}, draw: (c) => log.push(name + ":draw:" + (c.tag || "main")) });

test("scenes.pop settles a pending transition first; pixelate keeps the overlay underlay", () => {
  const log = [], k = { device: {} };
  const sc = scenes({ kino: k, width: 100, height: 100 });
  sc.add("a", sceneSpy("a", log)); sc.add("b", sceneSpy("b", log));
  sc.switch("a");
  sc.push("b", null, { type: "fade", duration: 400 });
  sc.pop();
  assert.equal(sc.current, "a");
  assert.equal(sc.busy, false);
  assert.ok(log.includes("b:enter") && log.includes("b:exit"));

  log.length = 0;
  const off = ctxFake(); off.tag = "off";
  const sc2 = scenes({ kino: k, width: 100, height: 100, offscreen: (w, h) => ({ width: w, height: h, getContext: () => off }) });
  sc2.add("base", sceneSpy("base", log)); sc2.add("over", sceneSpy("over", log));
  sc2.switch("base"); sc2.push("over", null, undefined, { overlay: true });
  sc2.pop({ type: "pixelate", duration: 400 });
  sc2.draw(ctxFake());
  assert.ok(log.includes("base:draw:off") && log.includes("over:draw:off"));
});

test("pixelate leaves the canvas's image smoothing as the game set it (pixel art stays crisp after the transition)", () => {
  const k = { device: {} }, off = ctxFake();
  const sc = scenes({ kino: k, width: 100, height: 100, offscreen: (w, h) => ({ width: w, height: h, getContext: () => off }) });
  sc.add("a", { draw() {} }); sc.add("b", { draw() {} });
  sc.switch("a");
  sc.switch("b", null, { type: "pixelate", duration: 400 });
  const ctx = ctxFake(), saved = [];
  ctx.imageSmoothingEnabled = false;
  ctx.save = () => saved.push(ctx.imageSmoothingEnabled);
  ctx.restore = () => { ctx.imageSmoothingEnabled = saved.pop(); };
  sc.draw(ctx);
  assert.equal(ctx.imageSmoothingEnabled, false);
});

test("skin.mjs has no stray semicolons", () => {
  assert.ok(!readFileSync(new URL("../game/skin.mjs", import.meta.url), "utf8").includes(";;"));
});
