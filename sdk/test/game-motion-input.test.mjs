import test from "node:test";
import assert from "node:assert/strict";
import { tilt, shake, input } from "../game/index.mjs";

function fake() {
  const cbs = [], starts = [];
  const kino = {
    motion: {
      start: (a) => { starts.push(a); return Promise.resolve(a.kinds); },
      stop: () => { starts.push("stop"); return Promise.resolve(null); },
      on: (cb) => { cbs.push(cb); return () => cbs.splice(cbs.indexOf(cb), 1); },
    },
    input: { on: () => () => {} },
  };
  const push = (e) => cbs.slice().forEach((c) => c({ type: "motion", t: 0, ...e }));
  return { kino, push, starts, cbs };
}
const pose = (pitch, roll) => ({ tilt: { pitch, roll, yaw: 0 } });

test("tilt: zero inside the deadzone, full at maxAngle, clamped past it", () => {
  const { kino, push, starts } = fake();
  const t = tilt({ kino, deadzone: 3, maxAngle: 30 });
  assert.deepEqual(starts[0], { rate: "game", kinds: ["tilt"] });
  push(pose(2, -2.9));
  assert.equal(t.dx, 0); assert.equal(t.dy, 0); assert.equal(t.active, false);
  push(pose(-30, 30));
  assert.equal(t.dx, 1); assert.equal(t.dy, 1); assert.equal(t.active, true);
  push(pose(60, -45));
  assert.equal(t.dx, -1); assert.equal(t.dy, -1);
  push(pose(0, 16.5));
  assert.ok(Math.abs(t.dx - 0.5) < 1e-9);
});

test("tilt: calibrate() zeroes the current pose", () => {
  const { kino, push } = fake();
  const t = tilt({ kino, deadzone: 0, maxAngle: 20 });
  push(pose(-40, 10));
  t.calibrate();
  assert.equal(t.dx, 0); assert.equal(t.dy, 0);
  push(pose(-40, 10));
  assert.equal(t.dx, 0);
  push(pose(-50, 20));
  assert.equal(t.dx, 0.5); assert.equal(t.dy, 0.5);
});

test("tilt merges into input().joystick() and dispose stops listening", () => {
  const { kino, push, cbs } = fake();
  const inp = input({ kino });
  const t = tilt({ kino, input: inp, deadzone: 0, maxAngle: 10 });
  push(pose(0, 5));
  assert.deepEqual(inp.joystick(), { dx: 0.5, dy: 0 });
  t.dispose();
  assert.equal(cbs.length, 0);
});

test("shake fires once per cooldown and only past the threshold", () => {
  const { kino, push, starts } = fake();
  let n = 0;
  tilt({ kino });
  const off = shake({ kino, threshold: 10, cooldownMs: 1000 }, () => n++);
  // Both helpers' kinds stay asked for.
  assert.deepEqual(starts[1], { rate: "game", kinds: ["tilt", "accel"] });
  push({ accel: { x: 0, y: 0, z: 9.81 }, t: 0 });
  assert.equal(n, 0);
  push({ accel: { x: 25, y: 0, z: 9.81 }, t: 100 });
  push({ accel: { x: -25, y: 0, z: 9.81 }, t: 600 });
  assert.equal(n, 1);
  push({ accel: { x: 25, y: 0, z: 9.81 }, t: 1200 });
  assert.equal(n, 2);
  off();
  push({ accel: { x: 25, y: 0, z: 9.81 }, t: 5000 });
  assert.equal(n, 2);
});

test("tilt.dispose() lets go of the stick: joystick() back to rest, and the sensors follow the helpers still in use", () => {
  const { kino, push, starts } = fake();
  const inp = input({ kino });
  const t = tilt({ kino, input: inp, deadzone: 0, maxAngle: 10 });
  const off = shake({ kino }, () => {});
  push(pose(0, 5));
  assert.deepEqual(inp.joystick(), { dx: 0.5, dy: 0 });
  t.dispose();
  t.dispose();
  assert.deepEqual(inp.joystick(), { dx: 0, dy: 0 });
  assert.equal(t.dx, 0); assert.equal(t.active, false);
  assert.deepEqual(starts.at(-1), { rate: "game", kinds: ["accel"] });
  off(); off();
  assert.equal(starts.at(-1), "stop");
  assert.equal(starts.filter((x) => x === "stop").length, 1);
});
