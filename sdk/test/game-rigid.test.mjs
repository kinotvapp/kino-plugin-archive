// game/rigid.mjs: optional planck.js rigid bodies in the kit's logical pixels, and `init --kind game --with rigid`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { rigidWorld } from "../game/rigid.mjs";
import { tiles } from "../game/world.mjs";
import { scaffold } from "../init.mjs";
import { validate } from "../validate.mjs";

const SDK = join(dirname(fileURLToPath(import.meta.url)), "..");
const STEP = 1000 / 60;
const run = (w, seconds) => { for (let i = 0; i < Math.round(seconds * 60); i++) w.step(STEP); };
const ground = (w) => w.box(200, 300, 400, 20, { type: "static" }); // top edge at y = 290

test("a dynamic box falls onto a static ground, stops moving and falls asleep", () => {
  const w = rigidWorld();
  ground(w);
  const b = w.box(200, 100, 20, 20);
  const y0 = b.y;
  run(w, 0.5);
  assert.ok(b.y > y0, "it fell");
  run(w, 6);
  assert.ok(Math.abs(b.y - 280) < 1, `rests on the ground, y=${b.y}`);
  assert.equal(b.isAwake(), false);
  const y1 = b.y;
  run(w, 1);
  assert.equal(b.y, y1);
});

test("a box dropped tilted on its corner rotates, then settles asleep", () => {
  const w = rigidWorld();
  ground(w);
  const b = w.box(200, 200, 20, 20, { angle: 0.6 });
  run(w, 0.8);
  assert.notEqual(b.angle, 0.6);
  run(w, 8);
  assert.equal(b.isAwake(), false);
  const quarter = Math.abs(b.angle) % (Math.PI / 2);
  assert.ok(Math.min(quarter, Math.PI / 2 - quarter) < 0.05, `flat on a side, angle=${b.angle}`);
});

test("a stack of 5 boxes is still standing after 3 s", () => {
  const w = rigidWorld();
  ground(w);
  const boxes = [0, 1, 2, 3, 4].map((i) => w.box(200, 280 - i * 20, 20, 20));
  run(w, 3);
  boxes.forEach((b, i) => {
    assert.ok(Math.abs(b.x - 200) < 2, `box ${i} x=${b.x}`);
    assert.ok(Math.abs(b.y - (280 - i * 20)) < 3, `box ${i} y=${b.y}`);
  });
});

test("a ball with restitution 0.8 bounces higher than one with 0", () => {
  const rise = (restitution) => {
    const w = rigidWorld();
    ground(w);
    const ball = w.circle(200, 150, 10, { restitution });
    let landed = false, low = 0, high = Infinity;
    w.onBegin(() => { landed = true; });
    for (let i = 0; i < 120; i++) {
      w.step(STEP);
      if (landed) { low = Math.max(low, ball.y); if (ball.y < low) high = Math.min(high, ball.y); }
    }
    return Number.isFinite(high) ? low - high : 0;
  };
  const bouncy = rise(0.8), dead = rise(0);
  assert.ok(bouncy > 30, `bouncy rose ${bouncy}`);
  assert.ok(dead < 2, `dead rose ${dead}`);
});

test("a revolute joint keeps the two anchors together", () => {
  const w = rigidWorld();
  const pivot = w.box(100, 50, 10, 10, { type: "static" });
  const arm = w.box(140, 50, 80, 8);
  const j = w.joint.revolute(pivot, arm, { x: 100, y: 50 });
  run(w, 2);
  const a = j.getAnchorA(), b = j.getAnchorB();
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.01);
  assert.ok(arm.angle > 0.5, "the arm swung down");
});

const gapPx = (j) => { const p = j.getAnchorA(), q = j.getAnchorB(); return Math.hypot(p.x - q.x, p.y - q.y) * 32; };
const noGravity = () => rigidWorld({ gravity: { x: 0, y: 0 } });

test("a rope caps the separation (px) and a distance joint keeps its length", () => {
  const w = rigidWorld();
  const top = w.box(100, 20, 10, 10, { type: "static" });
  const ball = w.circle(100, 40, 5);
  const rope = w.joint.rope(top, ball, { x: 100, y: 20 }, { x: 100, y: 40 }, 64);
  run(w, 3);
  assert.ok(rope.length <= 64.5 && rope.length > 60, `rope length ${rope.length}`);
  const w2 = rigidWorld();
  const a = w2.box(100, 20, 10, 10, { type: "static" }), b = w2.circle(100, 80, 5);
  const d = w2.joint.distance(a, b, { x: 100, y: 20 }, { x: 100, y: 80 }, { length: 60 });
  run(w2, 3);
  assert.ok(Math.abs(d.length - 60) < 1, `distance length ${d.length}`);
});

test("a weld holds the relative pose, a prismatic stays on its axis inside px limits", () => {
  const w = rigidWorld();
  const a = w.box(100, 20, 10, 10, { type: "static" }), b = w.box(130, 20, 30, 6);
  w.joint.weld(a, b, { x: 115, y: 20 });
  run(w, 3);
  assert.ok(Math.abs(b.x - 130) < 1 && Math.abs(b.y - 20) < 1 && Math.abs(b.angle) < 0.02, `${b.x},${b.y},${b.angle}`);
  const w2 = rigidWorld();
  const rail = w2.box(100, 20, 10, 10, { type: "static" }), cart = w2.box(100, 20, 10, 10);
  const p = w2.joint.prismatic(rail, cart, { x: 100, y: 20 }, { x: 0, y: 1 }, { enableLimit: true, lowerTranslation: 0, upperTranslation: 50 });
  run(w2, 3);
  assert.ok(Math.abs(cart.x - 100) < 0.5, "never leaves the vertical axis");
  assert.ok(Math.abs(p.translation - 50) < 1 && Math.abs(cart.y - 70) < 1, `slid to the 50 px limit: ${p.translation}, y=${cart.y}`);
});

test("a mouse joint drags a body toward the target moved with moveTo (px)", () => {
  const w = noGravity();
  const g = ground(w), b = w.circle(100, 100, 8);
  const j = w.joint.mouse(g, b, { x: 100, y: 100 });
  j.moveTo(220, 60);
  run(w, 3);
  assert.ok(Math.hypot(b.x - 220, b.y - 60) < 3, `${b.x},${b.y}`);
});

test("removed bodies leave the world", () => {
  const w = rigidWorld();
  const a = w.box(100, 100, 20, 20), b = w.circle(160, 100, 10);
  w.remove(b);
  assert.equal(w.world.getBodyCount(), 1);
  assert.doesNotThrow(() => run(w, 0.2));
  assert.ok(a);
});

test("onBegin fires once with the attached entities, onEnd when they part", () => {
  const w = rigidWorld();
  const floor = { name: "floor" }, ball = { name: "ball", x: 0, y: 0 };
  w.attach(ground(w), floor);
  w.attach(w.circle(200, 270, 10), ball);
  const begins = [], ends = [];
  w.onBegin((a, b, c) => begins.push([a.name, b.name, !!c]));
  w.onEnd((a, b) => ends.push([a.name, b.name]));
  run(w, 2);
  assert.equal(begins.length, 1);
  assert.deepEqual([...begins[0].slice(0, 2)].sort(), ["ball", "floor"]);
  assert.equal(begins[0][2], true);
  assert.equal(ends.length, 0);
});

test("attach copies the body's position and angle in pixels (box entities get their top-left)", () => {
  const w = rigidWorld();
  ground(w);
  const entity = { x: 0, y: 0, w: 20, h: 20, angle: 0 };
  const b = w.box(200, 100, 20, 20, { angle: 0.3 });
  w.attach(b, entity);
  const sprite = { x: 0, y: 0 };
  w.attach(w.circle(50, 50, 5, { type: "kinematic" }), sprite);
  run(w, 0.5);
  assert.equal(entity.x, b.x - 10);
  assert.equal(entity.y, b.y - 10);
  assert.equal(entity.angle, b.angle);
  assert.ok(entity.y > 90);
  assert.deepEqual([sprite.x, sprite.y], [50, 50], "no size: the centre");
});

test("fromTiles merges solid cells into few fixtures and a box rests on them", () => {
  const w = rigidWorld();
  const grid = [".....", ".....", "#####"].map((r) => r.split(""));
  const body = w.fromTiles(tiles({ cols: 5, rows: 3, size: 32, solid: (c, r) => grid[r][c] === "#" }), { solidOnly: true });
  const count = (b) => { let n = 0; for (let f = b.getFixtureList(); f; f = f.getNext()) n++; return n; };
  assert.equal(count(body), 1, "one run, one box");
  const b = w.box(80, 20, 20, 20);
  run(w, 4);
  assert.ok(Math.abs(b.y - 54) < 1, `rests on the row at y=64, y=${b.y}`);
  const l = rigidWorld().fromTiles(tiles({ cols: 5, rows: 3, size: 32, solid: (c, r) => r === 2 || (c === 0 && r < 2) }));
  assert.equal(count(l), 2, "the two rows of the column merge");
});

test("callbacks may spawn and remove bodies and joints (they run after the step)", () => {
  const w = rigidWorld();
  const floor = ground(w);
  const bodies = [];
  const ball = w.circle(200, 270, 10);
  bodies.push(ball);
  let spawned = null, fired = 0;
  w.onBegin((a, b) => {
    fired++;
    if (fired > 1) return;
    spawned = w.box(100, 50, 10, 10);      // createBody returns null while the world is locked
    w.joint.weld(floor, spawned, { x: 100, y: 50 });
    w.remove(ball);
  });
  assert.doesNotThrow(() => run(w, 1));
  assert.ok(spawned && typeof spawned.getPosition === "function");
  assert.equal(w.world.getBodyCount(), 2, "ground + spawned; the ball was removed");
});

test("onEnd fires with the right entities after they separate", () => {
  const w = rigidWorld();
  const floor = { name: "floor" }, ball = { name: "ball" };
  w.attach(ground(w), floor);
  const b = w.circle(200, 250, 10, { restitution: 0.9 });
  w.attach(b, ball);
  const ends = [];
  w.onEnd((x, y) => ends.push([x.name, y.name].sort().join("+")));
  run(w, 1.5);
  assert.ok(ends.length >= 1 && ends.every((e) => e === "ball+floor"), ends.join());
  const before = ends.length;
  w.remove(b); // destroying a touching body still names its entity
  assert.ok(ends.length >= before);
});

test("sync(alpha) blends the previous and current pose", () => {
  const w = rigidWorld();
  ground(w);
  const e = { x: 0, y: 0 }, b = w.box(200, 100, 20, 20);
  w.attach(b, e);
  w.step(STEP * 3);
  const cur = e.y;
  w.sync(0);
  assert.ok(e.y < cur, "alpha 0 is the pose before the last fixed step");
  w.sync(1);
  assert.equal(e.y, cur);
  assert.ok(w.alpha >= 0 && w.alpha < 1);
});

test("uneven dt gives the same result as even 60 Hz steps", () => {
  const sim = (dts) => {
    const w = rigidWorld();
    ground(w);
    const b = w.box(200, 100, 20, 20, { angle: 0.4 });
    for (const dt of dts) w.step(dt);
    return [b.x, b.y, b.angle];
  };
  const even = Array(60).fill(1000 / 60);
  const uneven = [7, 33, 50, 10, 4, 90, 16, 30, 60, 100, 5, 5, 40, 20, 1, 29, 200, 200, 94, 6];
  assert.equal(uneven.reduce((s, x) => s + x, 0), 1000);
  assert.deepEqual(sim(uneven), sim(even));
});

test("a long stall is clamped instead of spiralling", () => {
  const w = rigidWorld();
  ground(w);
  const b = w.box(200, 100, 20, 20);
  w.step(60000);
  assert.ok(Number.isFinite(b.y));
});

test("raycast reports the nearest hit; debugDraw paints through a 2D context", () => {
  const w = rigidWorld();
  ground(w);
  const hit = w.raycast(200, 100, 200, 400);
  assert.ok(Math.abs(hit.y - 290) < 0.01);
  assert.ok(Math.abs(hit.ny + 1) < 1e-6, "normal points up (y down)");
  assert.equal(w.raycast(0, 0, 10, 0), null);
  const calls = [];
  const pts = [];
  const ctx = new Proxy({}, { get: (_, k) => (...a) => { calls.push(k); if (k === "moveTo" || k === "lineTo" || k === "arc") pts.push([k, ...a]); }, set: () => true });
  w.circle(50, 70, 5); w.edge(0, 0, 10, 20);
  w.debugDraw(ctx);
  assert.ok(calls.includes("beginPath") && calls.includes("stroke"));
  const arc = pts.find((p) => p[0] === "arc");
  assert.ok(Math.abs(arc[1] - 50) < 1e-6 && Math.abs(arc[2] - 70) < 1e-6 && Math.abs(arc[3] - 5) < 1e-6, "circle drawn in px, not metres");
  assert.ok(pts.some((p) => p[0] === "lineTo" && Math.abs(p[1] - 10) < 1e-6 && Math.abs(p[2] - 20) < 1e-6), "edge end in px");
});

test("init --kind game leaves out the rigid module and vendor/; --with rigid copies them and validates", async () => {
  const root = mkdtempSync(join(tmpdir(), "kino-rigid-"));
  try {
    const plain = join(root, "plain"), rigid = join(root, "rigid");
    scaffold(plain, { kind: "game" });
    assert.ok(!existsSync(join(plain, "game/kit/rigid.mjs")));
    assert.ok(!existsSync(join(plain, "game/kit/vendor")));
    assert.ok(!readFileSync(join(SDK, "game/index.mjs"), "utf8").includes("rigid"), "index.mjs never pulls physics in");
    scaffold(rigid, { kind: "game", with: ["rigid"] });
    for (const f of ["game/kit/rigid.mjs", "game/kit/vendor/planck/planck.mjs", "game/kit/vendor/planck/LICENSE.txt"]) assert.ok(existsSync(join(rigid, f)), f);
    const m = JSON.parse(readFileSync(join(rigid, "kino-plugin.json"), "utf8"));
    assert.ok(JSON.parse(readFileSync(join(rigid, m.screen.web.index.path), "utf8")).files.some((f) => f.path === "game/kit/vendor/planck/planck.mjs"));
    assert.deepEqual((await validate(rigid)).problems, []);
    assert.throws(() => scaffold(join(root, "x"), { kind: "game", with: ["images"] }), /--with/);
    assert.throws(() => scaffold(join(root, "y"), { with: ["rigid"] }), /unknown --with rigid/);
    const vendored = readFileSync(join(SDK, "game/vendor/planck/planck.mjs"));
    assert.equal(createHash("sha256").update(vendored).digest("hex"), "70d3eed1eb7714823f93718fd90b671a41b9c7920b568f06dde695172eda16f1", "the vendored build is byte-identical to planck@1.5.1");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
