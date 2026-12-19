import test from "node:test";
import assert from "node:assert/strict";
import { camera3d, billboards, groundPlane, iso, depthSort } from "../game/index.mjs";

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} !~ ${b}`);
const fakeCtx = () => {
  const calls = [];
  return { calls, globalAlpha: 1, fillStyle: "", drawImage: (...a) => calls.push(["drawImage", ...a]), fillRect: (...a) => calls.push(["fillRect", ...a]) };
};
const cam = (o = {}) => camera3d({ viewW: 200, viewH: 100, ...o });

test("project: straight ahead lands at centre; scale = focal/depth; halves when depth doubles", () => {
  const c = cam();
  const focal = 50 / Math.tan((60 * Math.PI) / 360);
  const p = c.project(0, 0, 10);
  near(p.sx, 100); near(p.sy, 50); near(p.scale, focal / 10); near(p.depth, 10);
  near(c.project(0, 0, 20).scale, p.scale / 2);
});

test("project: behind the camera or beyond far is null", () => {
  const c = cam();
  assert.equal(c.project(0, 0, -5), null);
  assert.equal(c.project(0, 0, 2000), null);
});

test("yaw 90 degrees moves a point from +x to ahead; y up is screen up", () => {
  const c = cam({ yaw: Math.PI / 2 });
  const p = c.project(10, 0, 0);
  near(p.sx, 100); near(p.depth, 10);
  assert.ok(cam().project(0, 5, 10).sy < 50);
});

test("lookAt points the camera at the target", () => {
  const c = cam();
  c.lookAt(10, 0, 0);
  near(c.project(10, 0, 0).sx, 100);
});

test("billboards draws far before near, skips nulls, returns count", () => {
  const c = cam();
  const ctx = fakeCtx();
  const a = { id: "near" }, b = { id: "far" };
  const n = billboards(ctx, c, [
    { x: 0, y: 0, z: 5, sprite: a, w: 2, h: 2 },
    { x: 0, y: 0, z: 20, sprite: b, w: 2, h: 2 },
    { x: 0, y: 0, z: -3, sprite: a, w: 2, h: 2 },
  ]);
  assert.equal(n, 2);
  assert.equal(ctx.calls[0][1], b);
  assert.equal(ctx.calls[1][1], a);
  const p = c.project(0, 0, 5);
  near(ctx.calls[1][4], 2 * p.scale); // bottom anchored: top = sy - h*scale
  near(ctx.calls[1][2], p.sx - p.scale);
  near(ctx.calls[1][3], p.sy - 2 * p.scale);
});

test("billboards draws an AnimPlayer through draw() with scale and origin", () => {
  const c = cam();
  const seen = [];
  const sprite = { draw: (ctx, x, y, o) => seen.push([x, y, o]) };
  billboards(fakeCtx(), c, [{ x: 0, y: 0, z: 10, sprite, w: 1, h: 1, anchor: "center" }]);
  near(seen[0][2].originY, 0.5);
  near(seen[0][2].scale, c.project(0, 0, 10).scale);
});

const floorCtx = () => {
  const rows = []; let cur = null;
  return {
    rows, globalAlpha: 1, fillStyle: "", calls: [],
    createPattern: (img) => ({ img }), save() {}, restore() {},
    transform: (...m) => (cur = { m, pts: [] }),
    beginPath() {}, closePath() {}, moveTo: (u, v) => cur.pts.push([u, v]), lineTo: (u, v) => cur.pts.push([u, v]),
    fill: () => rows.push(cur), fillRect() { this.calls.push("fillRect"); },
  };
};
const rowY = (r) => { const [a, b, c, d, e, f] = r.m, [u, v] = r.pts[0]; return b * u + d * v + f; };
const img = { width: 64, height: 64 };
const floorCam = (o = {}) => cam({ y: 2, x: 50, z: 50, ...o });

test("groundPlane: one fill per row below the horizon, none above, at every yaw", () => {
  for (const yaw of [0, Math.PI / 4, Math.PI / 2]) {
    const ctx = floorCtx();
    groundPlane(ctx, floorCam({ yaw }), { image: img, tile: 10 });
    assert.equal(ctx.rows.length, 49, `yaw ${yaw}`); // rows 51..99 for horizon 50
    assert.ok(ctx.rows.every((r) => rowY(r) >= 51 - 1e-6));
  }
});

test("groundPlane: every row fills the full width in screen space", () => {
  for (const [yaw, pitch] of [[0, 0], [0.7, 0.2]]) {
    const ctx = floorCtx();
    groundPlane(ctx, floorCam({ yaw, pitch }), { image: img, tile: 10 });
    assert.ok(ctx.rows.length > 0);
    for (const r of ctx.rows) {
      const [a, b, c, d, e, f] = r.m;
      const xs = r.pts.map(([u, v]) => a * u + c * v + e), ys = r.pts.map(([u, v]) => b * u + d * v + f);
      near(Math.min(...xs), 0, 1e-6); near(Math.max(...xs), 200, 1e-6);
      near(ys[2] - ys[0], 1, 1e-6); // one row tall
    }
  }
});

test("groundPlane: yaw rotates the row's texture direction by 90 degrees", () => {
  const dir = (yaw) => {
    const ctx = floorCtx();
    groundPlane(ctx, floorCam({ yaw }), { image: img, tile: 10 });
    const [a, b, c, d] = ctx.rows[10].m, det = a * d - b * c;
    return [d / det, -b / det]; // texture-space image of the screen x axis
  };
  const d0 = dir(0), d90 = dir(Math.PI / 2);
  assert.ok(Math.abs(d0[1]) < 1e-6 && Math.abs(d0[0]) > 0);
  assert.ok(Math.abs(d90[0]) < 1e-6 && Math.abs(d90[1]) > 0);
});

test("groundPlane: perspective, no clamp - texture span of a row doubles when its depth doubles", () => {
  const ctx = floorCtx();
  groundPlane(ctx, floorCam(), { image: img, tile: 10 });
  const span = (r) => { const [a, b, c, d] = r.m, det = a * d - b * c; return 64 * Math.hypot(d / det, b / det); };
  // rows 10 and 20 px below the horizon: depth ~ 1/offset
  near(span(ctx.rows[9]) / span(ctx.rows[19]), 2, 1e-9);
  assert.ok(span(ctx.rows[0]) > 64 * 3); // far rows cover many repeats (not clamped to one)
});

test("groundPlane: horizon matches project() under pitch", () => {
  const c = floorCam({ pitch: 0.3 });
  const hz = c.project(0, c.y, 1000).sy;
  const ctx = floorCtx();
  groundPlane(ctx, c, { image: img, tile: 10 });
  assert.ok(ctx.rows.length > 0);
  assert.ok(ctx.rows.every((r) => rowY(r) > hz));
  near(rowY(ctx.rows[0]), Math.floor(hz) + 1, 1e-6);
  // the floor point under a row's centre projects back onto that row
  const row = ctx.rows[10], k = 64 / 10, [A, B] = row.pts;
  const p = c.project((A[0] + B[0]) / 2 / k, 0, (A[1] + B[1]) / 2 / k);
  near(p.sy, rowY(row), 1e-6);
  near(p.sx, 100, 1e-6);
});

test("groundPlane: fog adds a coloured strip; rows lowers the count", () => {
  const ctx = floorCtx();
  groundPlane(ctx, floorCam(), { image: img, tile: 10, rows: 25, fog: { color: "#fff", start: 1, end: 50 } });
  assert.ok(ctx.rows.length <= 25);
  assert.ok(ctx.calls.includes("fillRect"));
  assert.equal(ctx.globalAlpha, 1);
});

test("iso: toScreen/toWorld round-trip, sort back-to-front", () => {
  const v = iso({ tileW: 64, tileH: 32 });
  assert.deepEqual(v.toScreen(2, 1), { x: 32, y: 48 });
  assert.deepEqual(v.toScreen(2, 1, 10), { x: 32, y: 38 });
  for (const [c, r] of [[0, 0], [3, 5], [7, 2]]) {
    const s = v.toScreen(c, r), w = v.toWorld(s.x, s.y);
    near(w.col, c); near(w.row, r);
  }
  const items = [{ col: 2, row: 2, height: 0 }, { col: 0, row: 0, height: 1 }, { col: 0, row: 0, height: 0 }];
  assert.deepEqual(v.sort(items), [items[2], items[1], items[0]]);
});

test("depthSort is stable, far to near", () => {
  const items = [{ n: 1, depth: 5 }, { n: 2, depth: 9 }, { n: 3, depth: 5 }, { n: 4, depth: 1 }];
  assert.deepEqual(depthSort(items).map((i) => i.n), [2, 1, 3, 4]);
});
