import test from "node:test";
import assert from "node:assert/strict";
import { world, box, tiles, physics, controller } from "../game/index.mjs";

const setup = (opts) => { const w = world({}); return { w, p: physics(w, opts) }; };
const solid = (w, o) => w.add({ collider: box({}), group: "g", collidesWith: ["b"], solid: true, ...o });
const body = (w, o = {}, b = {}) => w.add({ x: 0, y: 0, w: 10, h: 10, vx: 0, vy: 0, collider: box({}), group: "b", collidesWith: ["g", "b"], solid: true, body: { type: "dynamic", ...b }, ...o });
const run = (p, ms, dt = 1000 / 60) => { for (let t = 0; t < ms; t += dt) p.step(dt); };

test("free fall follows v = g*t and lands on a solid with ground contact and vy 0", () => {
  const { w, p } = setup();
  const b = body(w, { y: -1000 });
  p.step(500);
  assert.ok(Math.abs(b.vy - 490) < 1e-6);
  solid(w, { x: -50, y: 100, w: 100, h: 20 });
  b.y = 0; b.vy = 0;
  run(p, 1500);
  assert.equal(b.contacts.ground, true);
  assert.ok(Math.abs(b.y - 90) < 0.01); assert.ok(Math.abs(b.vy) < 20);
});

test("bounce 0.5 returns half the speed", () => {
  const { w, p } = setup({ gravity: { x: 0, y: 0 } });
  solid(w, { x: -50, y: 100, w: 100, h: 20 });
  const b = body(w, { y: 70, vy: 200 }, { bounce: 0.5 });
  run(p, 300);
  assert.ok(Math.abs(b.vy + 100) < 1e-6, String(b.vy));
});

test("ground friction slows a sliding body to 0", () => {
  const { w, p } = setup();
  solid(w, { x: -500, y: 100, w: 2000, h: 20 });
  const b = body(w, { y: 90, vx: 100 }, { friction: 200 });
  run(p, 300); assert.ok(b.vx < 100 && b.vx > 0);
  run(p, 1000); assert.equal(b.vx, 0);
});

test("maxSpeed clamps and drag decays", () => {
  const { w, p } = setup();
  const b = body(w, { y: -5000 }, { maxSpeed: { y: 300 }, ax: 50 });
  b.body.maxSpeed.x = 40;
  run(p, 2000);
  assert.equal(b.vy, 300); assert.equal(b.vx, 40);
  const { w: w2, p: p2 } = setup({ gravity: { x: 0, y: 0 } });
  const d = body(w2, { vx: 100 }, { drag: 2 });
  run(p2, 1000); assert.ok(d.vx < 20 && d.vx > 0);
});

test("a fast body does not tunnel through a thin floor", () => {
  const { w, p } = setup();
  solid(w, { x: -50, y: 25, w: 100, h: 2 });
  const b = body(w, { y: 0, vy: 3000 });
  p.step(1000 / 60);
  assert.ok(b.y + b.h <= 25.001, String(b.y));
  assert.equal(b.contacts.ground, true);
});

test("one-way platform passes from below and holds from above", () => {
  const { w, p } = setup();
  solid(w, { x: -50, y: 100, w: 100, h: 4, oneWay: "up" });
  const up = body(w, { y: 140, vy: -700 });
  run(p, 300);
  assert.ok(up.y < 90 || up.y + up.h < 100, "passed through");
  run(p, 3000);
  assert.ok(Math.abs(up.y - 90) < 0.01); assert.equal(up.contacts.ground, true);
});

test("walking up a 45 degree slope keeps the body on the slope", () => {
  const slope = (c, r) => (c >= 2 && c <= 4 && r === 7 - c ? "/" : null);
  const isSolid = (c, r) => r >= 6 || (c >= 3 && c <= 4 && r > 7 - c) || slope(c, r) !== null;
  const { w, p } = setup();
  w.add({ x: 0, y: 0, w: 0, h: 0, collider: tiles({ cols: 12, rows: 8, size: 10, solid: isSolid, slope }), group: "g", collidesWith: ["b"], solid: true });
  const b = body(w, { x: 0, y: 40 });
  run(p, 300);
  assert.equal(b.contacts.ground, true); assert.ok(Math.abs(b.y + b.h - 60) < 0.5);
  b.vx = 60;
  for (let i = 0; i < 100; i++) {
    p.step(1000 / 60);
    const cx = b.x + 5;
    if (cx > 21 && cx < 49) {
      assert.equal(b.contacts.ground, true, "x=" + b.x);
      assert.ok(Math.abs(b.y + b.h - (60 - (cx - 20))) < 1.5, "feet " + (b.y + b.h) + " at cx " + cx);
    }
  }
  assert.ok(b.x > 30);
});

test("a body on a moving kinematic platform moves with it", () => {
  const { w, p } = setup();
  const pl = solid(w, { x: 0, y: 100, w: 60, h: 10, vx: 50, vy: 0, body: { type: "kinematic" } });
  const b = body(w, { x: 20, y: 90 });
  run(p, 1000);
  assert.ok(pl.x > 49 && pl.x < 52);
  assert.ok(Math.abs(b.x - pl.x - 20) < 1.5, String(b.x - pl.x));
  assert.equal(b.contacts.ground, true);
});

test("a pushable box moves when pushed by a heavier body, not a lighter one", () => {
  const { w, p } = setup();
  solid(w, { x: -500, y: 100, w: 2000, h: 20 });
  const crate = body(w, { x: 30, y: 90 }, { pushable: true, mass: 1, friction: 1000 });
  const heavy = body(w, { x: 0, y: 90, vx: 100 }, { mass: 5 });
  run(p, 500);
  assert.ok(crate.x > 30, "crate moved " + crate.x);
  assert.ok(heavy.x + 10 <= crate.x + 0.01);
  const { w: w2, p: p2 } = setup();
  solid(w2, { x: -500, y: 100, w: 2000, h: 20 });
  const c2 = body(w2, { x: 30, y: 90 }, { pushable: true, mass: 5 });
  const l2 = body(w2, { x: 0, y: 90, vx: 100 }, { mass: 1 });
  run(p2, 500);
  assert.equal(c2.x, 30); assert.ok(l2.x + 10 <= 30.01);
});

test("controller: coyote time allows a jump shortly after leaving a ledge, not after", () => {
  for (const [wait, jumps] of [[60, true], [200, false]]) {
    const { w, p } = setup();
    solid(w, { x: -500, y: 100, w: 500, h: 20 });
    const b = body(w, { x: -5, y: 90, vx: 100 });
    const c = controller(b, { jumpSpeed: 400, coyoteMs: 100 });
    let left = -1;
    for (let i = 0; i < 200; i++) {
      c.update(1000 / 60); p.step(1000 / 60);
      if (!b.contacts.ground && left < 0) { left = i; b.vx = 0; break; }
    }
    assert.ok(left >= 0);
    for (let t = 0; t < wait; t += 1000 / 60) { c.update(1000 / 60); p.step(1000 / 60); }
    c.jump(); c.update(1000 / 60);
    assert.equal(b.vy < 0, jumps, "wait " + wait + " vy " + b.vy);
  }
});

test("controller: a jump pressed shortly before landing fires on landing", () => {
  const { w, p } = setup();
  solid(w, { x: -500, y: 100, w: 1000, h: 20 });
  const b = body(w, { y: 60 });
  const c = controller(b, { jumpSpeed: 400, bufferMs: 120 });
  let pressed = false, jumped = false;
  for (let i = 0; i < 120; i++) {
    if (!pressed && b.vy > 0 && b.y + b.h > 90) { c.jump(); pressed = true; }
    c.update(1000 / 60);
    if (pressed && b.vy < -300) { jumped = true; break; }
    p.step(1000 / 60);
  }
  assert.ok(pressed && jumped);
});

test("controller move() accelerates up to runMax and stops under friction", () => {
  const { w, p } = setup();
  solid(w, { x: -5000, y: 100, w: 20000, h: 20 });
  const b = body(w, { y: 90 }, { friction: 400 });
  const c = controller(b, { jumpSpeed: 300, runAccel: 800, runMax: 120 });
  c.move(1);
  for (let i = 0; i < 90; i++) { c.update(1000 / 60); p.step(1000 / 60); }
  assert.ok(b.vx >= 119 && b.vx <= 120 + 800 / 60 + 1e-6, String(b.vx));
  c.move(0);
  for (let i = 0; i < 90; i++) { c.update(1000 / 60); p.step(1000 / 60); }
  assert.equal(b.vx, 0);
});

test("solid pair events fire under physics: enter, stay while resting, exit after leaving", () => {
  const { w, p } = setup();
  const floor = solid(w, { x: -500, y: 100, w: 1000, h: 20 });
  const b = body(w, { y: 80 });
  const log = [];
  w.onCollide((a, c, kind) => { if ((a === b && c === floor) || (a === floor && c === b)) log.push(kind); });
  run(p, 500);
  assert.equal(log[0], "enter"); assert.equal(log.filter((k) => k === "enter").length, 1);
  assert.ok(log.filter((k) => k === "stay").length > 3);
  b.vy = -600; run(p, 400);
  assert.equal(log.at(-1), "exit");
});

test("oneWay works with plain world.step: passes from below, holds from above", () => {
  const w = world({});
  w.add({ x: -50, y: 100, w: 100, h: 4, collider: box({}), group: "g", collidesWith: ["b"], solid: true, oneWay: "up" });
  const below = w.add({ x: 0, y: 130, w: 10, h: 10, vx: 0, vy: -300, collider: box({}), group: "b", collidesWith: ["g"], solid: true });
  for (let i = 0; i < 20; i++) w.step(1000 / 60);
  assert.ok(below.y < 90, "passed through: " + below.y);
  const above = w.add({ x: 0, y: 60, w: 10, h: 10, vx: 0, vy: 0, collider: box({}), group: "b", collidesWith: ["g"], solid: true });
  for (let i = 0; i < 22; i++) { above.vy += 10; w.step(1000 / 60); } // world.step moves at most about the platform thickness per step
  assert.ok(Math.abs(above.y - 90) < 1, "held: " + above.y); assert.equal(above.contacts.ground, true);
});

test("sub-step cap warns once", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { w, p } = setup({ maxStep: 0.0001 });
  body(w, { vy: 5000 });
  p.step(16); p.step(16);
  assert.equal(warn.mock.callCount(), 1);
});

test("restSpeed option stops bounces below the cutoff", () => {
  const { w, p } = setup({ gravity: { x: 0, y: 0 }, restSpeed: 300 });
  solid(w, { x: -50, y: 100, w: 100, h: 20 });
  const b = body(w, { y: 70, vy: 200 }, { bounce: 0.5 });
  run(p, 300);
  assert.equal(b.vy, 0);
});

test("perf guard: broadphase keeps solid queries sparse with many entities and one fast body", () => {
  const { w, p } = setup();
  let reads = 0;
  const counted = (o) => { const g = o.collidesWith; return { ...o, get collidesWith() { reads++; return g; } }; };
  for (let i = 0; i < 2000; i++) w.add(counted({ x: (i % 100) * 40, y: 600 + Math.floor(i / 100) * 40, w: 30, h: 30, collider: box({}), group: "g", collidesWith: ["b"], solid: true }));
  for (let i = 0; i < 100; i++) body(w, { x: (i % 100) * 40 + 10, y: 500 }, { type: "dynamic" });
  const fast = body(w, { x: 5, y: 0, vy: 4000 });
  const t0 = Date.now();
  p.step(1000 / 60);
  const ms = Date.now() - t0;
  assert.ok(ms < 1000, ms + " ms");
  // brute force would read collidesWith of ~2100 colliders for every solids() call (>= 100 bodies x 2 axes)
  assert.ok(reads < 2100 * 100, "reads " + reads);
  assert.ok(fast.y > 0);
});
