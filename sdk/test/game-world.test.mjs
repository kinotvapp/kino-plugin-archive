import test from "node:test";
import assert from "node:assert/strict";
import { world, box, circle, tiles, fromHitbox, overlaps } from "../game/index.mjs";

const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const layers = [{ name: "bg", order: 0 }, { name: "fg", order: 2 }, { name: "hid", order: 1, visible: false }];
const mask = (a, b) => a.group && b.group && a.collidesWith?.includes(b.group) && b.collidesWith?.includes(a.group);

test("box vs box pushes out on the smaller axis and sets ground", () => {
  const w = world({ layers });
  const ground = w.add({ x: -50, y: 8, w: 100, h: 10, collider: box({}), group: "ground", collidesWith: ["p"], solid: true });
  const p = w.add({ x: 0, y: 0, w: 10, h: 10, vx: 0, vy: 0, collider: box({}), group: "p", collidesWith: ["ground"], solid: true });
  w.step(16);
  assert.equal(p.y, -2); assert.equal(p.x, 0); assert.equal(ground.y, 8);
  assert.equal(p.contacts.ground, true); assert.equal(p.contacts.left, false);
  assert.equal(ground.contacts.ceiling, true);
});

test("side push-out sets left/right contacts", () => {
  const w = world({ layers });
  w.add({ x: 10, y: -50, w: 10, h: 100, collider: box({}), group: "wall", collidesWith: ["p"], solid: true });
  const p = w.add({ x: 2, y: 0, w: 10, h: 10, vx: 0, vy: 0, collider: box({}), group: "p", collidesWith: ["wall"], solid: true });
  w.step(16);
  assert.equal(p.x, 0); assert.equal(p.contacts.right, true);
});

test("circle vs box: touching at the exact boundary is not overlap", () => {
  const w = world({ layers });
  const b = w.add({ x: 0, y: 0, w: 10, h: 10, collider: box({}), group: "a", collidesWith: ["a"] });
  const c = w.add({ x: 15, y: 5, w: 0, h: 0, collider: circle({ r: 5 }), group: "a", collidesWith: ["a"] });
  assert.deepEqual(w.overlapping(b), []);
  c.x = 14.9;
  assert.deepEqual(w.overlapping(b), [c]);
  assert.deepEqual(w.at(5, 5), [b]);
});

test("collidesWith mismatch one way means no collision", () => {
  const w = world({ layers });
  const ev = []; w.onCollide((a, b, ph) => ev.push(ph));
  w.add({ x: 0, y: 0, w: 10, h: 10, collider: box({}), group: "a", collidesWith: ["b"] });
  w.add({ x: 5, y: 5, w: 10, h: 10, collider: box({}), group: "b", collidesWith: [] });
  w.step(16);
  assert.deepEqual(ev, []);
});

test("trigger fires enter, stay, exit and is never pushed", () => {
  const w = world({ layers });
  const ev = []; w.onCollide((a, b, ph) => ev.push(ph));
  const t = w.add({ x: 0, y: 0, w: 10, h: 10, collider: box({}), group: "sensor", collidesWith: ["p"], trigger: true });
  const p = w.add({ x: 5, y: 5, w: 10, h: 10, vx: 0, vy: 0, collider: box({}), group: "p", collidesWith: ["sensor"], solid: true });
  w.step(16); w.step(16);
  p.x = 100; w.step(16);
  assert.deepEqual(ev, ["enter", "stay", "exit"]);
  assert.equal(t.x, 0);
  p.x = 5; w.step(16); assert.equal(p.x, 5); assert.equal(p.y, 5);
});

test("tile collider stops a falling entity on the right row", () => {
  const w = world({ layers });
  w.add({ x: 0, y: 100, w: 64, h: 32, collider: tiles({ cols: 4, rows: 2, size: 16, solid: (c, r) => r === 1 }), group: "ground", collidesWith: ["p"], solid: true });
  const p = w.add({ x: 20, y: 60, w: 10, h: 10, vx: 0, vy: 100, collider: box({}), group: "p", collidesWith: ["ground"], solid: true });
  for (let i = 0; i < 40; i++) w.step(50);
  assert.equal(p.y, 106); assert.equal(p.contacts.ground, true);
});

test("fromHitbox uses the sheet hitbox offsets", () => {
  const c = fromHitbox({ hitbox: (i) => ({ x: 2, y: 3, w: 6, h: 7, i }) }, 1);
  assert.deepEqual(c, { type: "box", w: 6, h: 7, offX: 2, offY: 3 });
});

test("raycast down hits the nearest solid and respects the mask", () => {
  const w = world({ layers });
  const g = w.add({ x: -10, y: 50, w: 100, h: 10, collider: box({}), group: "ground", solid: true });
  const wl = w.add({ x: -10, y: 80, w: 100, h: 10, collider: box({}), group: "wall", solid: true });
  assert.deepEqual(w.raycast(5, 0, "down", 200), { entity: g, dist: 50 });
  assert.deepEqual(w.raycast(5, 0, "down", 200, ["wall"]), { entity: wl, dist: 80 });
  assert.equal(w.raycast(5, 0, "down", 20), null);
  assert.equal(w.raycast(500, 0, "down", 200), null);
});

test("draw: layers by order, skips invisible, sorts z then y, parallax and alpha", () => {
  const w = world({ layers: [...layers, { name: "far", order: -1, parallax: 0.5, alpha: 0.5 }] });
  const log = [];
  const sp = (n) => ({ draw: (ctx, x, y) => log.push(`${n}@${ctx.globalAlpha}`) });
  w.add({ x: 0, y: 5, layer: "fg", z: 1, sprite: sp("fgz1y5") });
  w.add({ x: 0, y: 9, layer: "fg", z: 0, sprite: sp("fgz0y9") });
  w.add({ x: 0, y: 1, layer: "fg", z: 0, sprite: sp("fgz0y1") });
  w.add({ x: 0, y: 0, layer: "hid", sprite: sp("hid") });
  w.add({ x: 0, y: 0, layer: "bg", sprite: sp("bg") });
  w.add({ x: 0, y: 0, layer: "far", sprite: sp("far") });
  const ctx = { globalAlpha: 1, save() { log.push("save"); }, restore() {}, translate: (x, y) => log.push(`t${x},${y}`) };
  w.draw(ctx, { x: 100, y: 20 });
  assert.deepEqual(log.filter((s) => !["save"].includes(s)), ["t-50,-10", "far@0.5", "t-100,-20", "bg@1", "t-100,-20", "fgz0y1@1", "fgz0y9@1", "fgz1y5@1"]);
  w.setLayer("hid", { visible: true, order: -5 });
  log.length = 0; w.draw(ctx, { x: 0, y: 0 });
  assert.ok(log.some((s) => s.startsWith("hid")));
  assert.ok(log.findIndex((s) => s.startsWith("hid")) < log.findIndex((s) => s.startsWith("far")));
});

test("broadphase pairs equal brute force on 200 seeded entities", () => {
  const rnd = mulberry32(42), w = world({ layers, cell: 32, skin: 0 });
  const groups = ["a", "b", "c"], es = [];
  for (let i = 0; i < 200; i++) {
    const circ = rnd() < 0.3, s = 4 + rnd() * 20;
    es.push(w.add({ x: rnd() * 600, y: rnd() * 400, w: s, h: s, collider: circ ? circle({ r: s / 2, offX: s / 2, offY: s / 2 }) : box({}), group: groups[i % 3], collidesWith: [groups[(i + 1) % 3], groups[(i + 2) % 3]] }));
  }
  const aabb = (e) => e.collider.type === "circle" ? { x: e.x, y: e.y, w: e.w, h: e.h } : e;
  const key = (a, b) => es.indexOf(a) < es.indexOf(b) ? `${es.indexOf(a)}-${es.indexOf(b)}` : `${es.indexOf(b)}-${es.indexOf(a)}`;
  const brute = new Set();
  for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++)
    if (mask(es[i], es[j]) && overlaps(aabb(es[i]), aabb(es[j]))) brute.add(key(es[i], es[j]));
  const got = new Set(w.broadphase().map(([a, b]) => key(a, b)));
  assert.ok(brute.size > 20);
  assert.deepEqual([...got].sort(), [...brute].sort());
});

const resting = (gravity) => {
  const w = world({ layers }), ev = [];
  w.onCollide((a, b, ph) => ev.push(ph));
  w.add({ x: -50, y: 10, w: 100, h: 10, collider: box({}), group: "ground", collidesWith: ["p"], solid: true });
  const p = w.add({ x: 0, y: 0, w: 10, h: 10, vx: 0, vy: 20, collider: box({}), group: "p", collidesWith: ["ground"], solid: true });
  const grounded = [];
  for (let i = 0; i < 8; i++) {
    w.step(100);
    grounded.push(p.contacts.ground);
    if (p.contacts.ground) p.vy = gravity ? 20 : 0;
  }
  return { p, ev, grounded };
};
test("resting without gravity keeps ground and only stay events", () => {
  const { p, ev, grounded } = resting(false);
  assert.ok(grounded.slice(1).every(Boolean) && grounded[0]);
  assert.equal(p.y, 0);
  assert.deepEqual(ev, ["enter", ...Array(ev.length - 1).fill("stay")]);
});
test("resting with gravity every step keeps ground every step", () => {
  const { grounded, ev } = resting(true);
  assert.ok(grounded.every(Boolean));
  assert.deepEqual(ev, ["enter", ...Array(ev.length - 1).fill("stay")]);
});
