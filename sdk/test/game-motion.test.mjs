import test from "node:test";
import assert from "node:assert/strict";
import { easings, tweens, timers, scenes, cameraFx, particles } from "../game/index.mjs";

const kino = (reducedMotion = false) => ({ device: { reducedMotion } });
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} != ${b}`);
const fakeCtx = () => {
  const calls = [], ctx = { calls, canvas: { width: 100, height: 50 } };
  for (const m of ["save", "restore", "translate", "scale", "fillRect", "beginPath", "rect", "arc", "clip", "drawImage", "fill"])
    ctx[m] = (...a) => calls.push([m, ...a, ctx.globalAlpha]);
  return ctx;
};

test("every easing maps 0 to 0 and 1 to 1; bounce/elastic end monotone-ish at 1", () => {
  for (const [name, f] of Object.entries(easings)) { near(f(0), 0, 1e-9); near(f(1), 1, 1e-9); assert.ok(name); }
  assert.ok(easings.bounceOut(0.99) > 0.97);
  assert.ok(Math.abs(easings.elasticOut(0.99) - 1) < 0.05);
});

test("tween reaches the exact end, fires onComplete once, delay holds the start", async () => {
  const tw = tweens({ kino: kino() }), o = { x: 0 };
  let done = 0, last = -1;
  const t = tw.to(o, { x: 10 }, { duration: 100, delay: 50, ease: "linear", onComplete: () => done++, onUpdate: (v) => (last = v) });
  tw.update(40); assert.equal(o.x, 0);
  tw.update(60); near(o.x, 5);
  assert.ok(last >= 0);
  tw.update(100); assert.equal(o.x, 10);
  tw.update(100); assert.equal(done, 1);
  await t.finished;
});

test("yoyo + repeat 1 returns to the start; unknown prop throws TypeError", () => {
  const tw = tweens({ kino: kino() }), o = { x: 0 };
  tw.to(o, { x: 10 }, { duration: 100, ease: "linear", yoyo: true, repeat: 1 });
  tw.update(100); assert.equal(o.x, 10);
  tw.update(100); assert.equal(o.x, 0);
  assert.throws(() => tw.to(o, { nope: 1 }, { duration: 1 }), TypeError);
});

test("sequence runs in order, parallel ends with the longest", () => {
  const tw = tweens({ kino: kino() }), a = { v: 0 }, b = { v: 0 };
  const seq = tw.sequence([{ target: a, props: { v: 1 }, duration: 100, ease: "linear" }, { target: b, props: { v: 1 }, duration: 100, ease: "linear" }]);
  tw.update(100); assert.equal(a.v, 1); assert.equal(b.v, 0);
  tw.update(100); assert.equal(b.v, 1);
  const c = { v: 0 }, d = { v: 0 };
  tw.parallel([{ target: c, props: { v: 1 }, duration: 50, ease: "linear" }, { target: d, props: { v: 1 }, duration: 200, ease: "linear" }]);
  tw.update(50); assert.equal(c.v, 1); assert.ok(d.v < 1);
  tw.update(150); assert.equal(d.v, 1);
  assert.ok(seq.finished instanceof Promise);
});

test("colour tween interpolates per channel; reducedMotion jumps to the end", () => {
  const tw = tweens({ kino: kino() }), o = { c: "#000000" };
  tw.to(o, { c: "#ff8040" }, { duration: 100, ease: "linear" });
  tw.update(50); assert.equal(o.c, "#804020");
  const r = tweens({ kino: kino(true) }), p = { x: 0 };
  let done = 0;
  r.to(p, { x: 9 }, { duration: 1000, onComplete: () => done++ });
  r.update(16); assert.equal(p.x, 9); assert.equal(done, 1);
});

test("timers fire at game time and stop when cancelled", () => {
  const tm = timers(), hits = [];
  tm.after(100, () => hits.push("a"));
  const ev = tm.every(50, () => hits.push("e"));
  tm.update(49); assert.deepEqual(hits, []);
  tm.update(1); assert.deepEqual(hits, ["e"]);
  tm.update(100); assert.equal(hits.filter((h) => h === "e").length, 3);
  ev.cancel(); const n = hits.length; tm.update(500); assert.equal(hits.length, n);
  assert.equal(hits.filter((h) => h === "a").length, 1);
});

const mk = (log, name) => ({
  enter: (d) => log.push(`enter:${name}:${d}`), exit: () => log.push(`exit:${name}`),
  update: () => {}, draw: (c) => c.fillRect(0, 0, 1, 1), input: () => log.push(`input:${name}`),
});

test("switch with fade exits then enters at the midpoint and blocks input meanwhile", () => {
  const log = [], ctx = fakeCtx(), s = scenes({ ctx, kino: kino(), width: 100, height: 50 });
  s.add("a", mk(log, "a")); s.add("b", mk(log, "b"));
  s.switch("a", 1);
  log.length = 0;
  s.switch("b", 2, { type: "fade", duration: 400 });
  s.update(100); assert.deepEqual(log, []); assert.equal(s.busy, true);
  s.input({}); assert.deepEqual(log, []);
  s.update(100); assert.deepEqual(log, ["exit:a", "enter:b:2"]);
  s.draw(ctx);
  s.update(300); assert.equal(s.busy, false); assert.equal(s.current, "b");
  s.input({}); assert.equal(log.at(-1), "input:b");
});

test("every transition type draws without error; push/pop restore without enter", () => {
  for (const type of ["fade", "crossfade", "slide", "wipe", "iris", "pixelate"]) {
    const log = [], ctx = fakeCtx(), offs = [];
    const s = scenes({ ctx, kino: kino(), width: 100, height: 50, offscreen: (w, h) => { const c = fakeCtx(); c.canvas = { width: w, height: h }; offs.push(c); return c; } });
    s.add("a", mk(log, "a")); s.add("b", mk(log, "b"));
    s.switch("a"); s.switch("b", null, { type, duration: 200 });
    for (let i = 0; i < 4; i++) { s.update(50); s.draw(ctx); }
    assert.equal(s.current, "b", type); assert.equal(s.busy, false);
  }
  const log = [], ctx = fakeCtx(), s = scenes({ ctx, kino: kino(), width: 100, height: 50 });
  s.add("a", mk(log, "a")); s.add("m", mk(log, "m"));
  s.switch("a", 1); s.push("m", 2); assert.equal(s.current, "m");
  log.length = 0; s.pop(); assert.equal(s.current, "a");
  assert.deepEqual(log, ["exit:m"]);
});

test("reducedMotion makes switches instant (fade capped at 100 ms)", () => {
  const log = [], ctx = fakeCtx(), s = scenes({ ctx, kino: kino(true), width: 100, height: 50 });
  s.add("a", mk(log, "a")); s.add("b", mk(log, "b"));
  s.switch("a"); s.switch("b", null, { type: "slide", duration: 400 });
  assert.equal(s.busy, false); assert.equal(s.current, "b");
  s.switch("a", null, { type: "fade", duration: 400 }); assert.equal(s.busy, true);
  s.update(100); assert.equal(s.busy, false);
});

test("shake offsets stay within intensity and stop at ms; flash fades; zoomTo reaches target", () => {
  const cam = { x: 0, y: 0 }, fx = cameraFx(cam, { kino: kino(), random: () => 1, width: 100, height: 50 });
  fx.shake(8, 200);
  const ctx = fakeCtx();
  fx.update(10); fx.apply(ctx);
  const t = ctx.calls.find((c) => c[0] === "translate");
  assert.ok(Math.abs(t[1]) <= 8 && Math.abs(t[2]) <= 8);
  cam.x = 33; const c0 = fakeCtx(); fx.apply(c0);
  assert.ok(!c0.calls.some((c) => c[0] === "translate" && c[1] === -33), "apply must not scroll by the camera");
  cam.x = 0;
  fx.update(300); const c2 = fakeCtx(); fx.apply(c2);
  assert.deepEqual(c2.calls.find((c) => c[0] === "translate").slice(1, 3), [0, 0]);
  fx.flash("#fff", 100); fx.update(50); const c3 = fakeCtx(); fx.drawOverlay(c3);
  assert.equal(c3.calls.filter((c) => c[0] === "fillRect").length, 1);
  fx.update(100); const c4 = fakeCtx(); fx.drawOverlay(c4); assert.equal(c4.calls.length, 0);
  fx.zoomTo(2, 100, "linear"); fx.update(100); assert.equal(fx.zoom, 2);
  const r = cameraFx({ x: 0, y: 0 }, { kino: kino(true), width: 100, height: 50 }); r.shake(8, 200); r.flash("#fff", 100);
  r.update(10); const c5 = fakeCtx(); r.drawOverlay(c5); assert.equal(c5.calls.length, 0);
});

test("follow moves the camera toward the target and respects the deadzone", () => {
  const cam = { x: 0, y: 0 }, fx = cameraFx(cam, { kino: kino(), width: 100, height: 50 }), tgt = { x: 100, y: 0 };
  fx.follow(tgt, { lerp: 0.5, deadzone: { w: 20, h: 20 } });
  fx.update(1000 / 60); assert.ok(cam.x > 0 && cam.x < 100);
  const f1 = cameraFx(cam, { kino: kino(), width: 100, height: 50 }); cam.x = 0; f1.follow(tgt, { lerp: 0.5 });
  for (let i = 0; i < 200; i++) f1.update(1000 / 60);
  near(cam.x, 100 - 50, 0.5); near(cam.y, 0 - 25, 0.5); // target centred on a 100x50 view
  const cam2 = { x: 95, y: 0 }, fx2 = cameraFx(cam2, { kino: kino(), width: 100, height: 50 });
  fx2.follow({ x: 145, y: 25 }, { lerp: 0.5, deadzone: { w: 20, h: 20 } });
  fx2.update(1000 / 60); assert.equal(cam2.x, 95);
});

test("particle pool never exceeds max and particles die at life", () => {
  const p = particles({ max: 10, kino: kino() });
  p.burst(0, 0, { count: 50, life: 100, speed: 50 });
  assert.equal(p.alive, 10);
  p.update(99); assert.equal(p.alive, 10);
  p.update(2); assert.equal(p.alive, 0);
  const s = p.stream(0, 0, { rate: 100, life: 1000 });
  p.update(100); assert.ok(p.alive >= 9 && p.alive <= 10);
  s.stop(); p.update(2000); assert.equal(p.alive, 0);
  p.burst(5, 5, { count: 3, life: 100, colors: ["#f00", "#0f0"], shape: "circle" });
  const ctx = fakeCtx(); p.draw(ctx);
  assert.equal(ctx.calls.filter((c) => c[0] === "arc").length, 3);
});

test("scenes and cameraFx demand the logical view size", () => {
  assert.throws(() => scenes({ ctx: fakeCtx(), kino: kino() }), /width\/height/);
  assert.throws(() => cameraFx({ x: 0, y: 0 }, { kino: kino() }), /width\/height/);
  assert.doesNotThrow(() => scenes({ ctx: fakeCtx(), kino: kino(), size: () => ({ viewW: 10, viewH: 10 }) }));
});

test("switch during a running transition exits the right scene", () => {
  const log = [], ctx = fakeCtx(), s = scenes({ ctx, kino: kino(), width: 100, height: 50 });
  s.add("a", mk(log, "a")); s.add("b", mk(log, "b")); s.add("c", mk(log, "c"));
  s.switch("a"); s.switch("b", null, { type: "fade", duration: 400 });
  s.update(50); log.length = 0;
  s.switch("c", null);
  assert.deepEqual(log, ["exit:a", "enter:b:null", "exit:b", "enter:c:null"]);
  assert.equal(s.current, "c");
});

test("push with overlay keeps drawing the scene underneath; input goes to the top only", () => {
  const log = [], ctx = fakeCtx(), s = scenes({ ctx, kino: kino(), width: 100, height: 50 });
  const under = mk(log, "a"); let drew = 0; under.draw = () => drew++;
  s.add("a", under); s.add("m", mk(log, "m"));
  s.switch("a"); s.push("m", null, undefined, { overlay: true });
  s.draw(ctx); assert.equal(drew, 1);
  s.input({}); assert.equal(log.at(-1), "input:m");
  s.pop(); s.push("m"); drew = 0; s.draw(ctx); assert.equal(drew, 0);
});
