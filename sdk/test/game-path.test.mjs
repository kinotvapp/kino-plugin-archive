import test from "node:test";
import assert from "node:assert/strict";
import { grid, astar, smooth, flowField } from "../game/path.mjs";
import { tiles } from "../game/world.mjs";

const parse = (rows, cost) => grid(rows[0].length, rows.length, (c, r) => rows[r][c] !== "#", cost);
const len = (p) => p.reduce((s, q, i) => i ? s + Math.hypot(q.c - p[i - 1].c, q.r - p[i - 1].r) : 0, 0);

test("open field: 4-way is manhattan, 8-way is diagonal", () => {
  const g = parse(["........", "........", "........", "........"]);
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 5, r: 3 }).length, 9);
  const d = astar(g, { c: 0, r: 0 }, { c: 5, r: 3 }, { diagonal: true });
  assert.equal(d.length, 6);
  assert.deepEqual([d[0].c, d[0].r, d.at(-1).c, d.at(-1).r], [0, 0, 5, 3]);
});

test("walls: shortest detour, unreachable -> null", () => {
  const g = parse(["..#..", "..#..", "..#..", "....."]);
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 4, r: 0 }).length, 11);
  const h = parse(["..#..", "..#..", "..#.."]);
  assert.equal(astar(h, { c: 0, r: 0 }, { c: 4, r: 0 }), null);
  assert.equal(astar(g, { c: 2, r: 0 }, { c: 4, r: 0 }), null, "start inside a wall");
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 9, r: 0 }), null, "out of bounds");
});

test("no corner cutting between diagonal walls", () => {
  const g = parse([".#", "#."]);
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 1, r: 1 }, { diagonal: true }), null);
  const g2 = parse([".#.", "...", "..."]);
  const p = astar(g2, { c: 0, r: 0 }, { c: 2, r: 0 }, { diagonal: true });
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1], b = p[i];
    if (a.c !== b.c && a.r !== b.r) { assert.ok(g2.walkable(b.c, a.r) && g2.walkable(a.c, b.r)); }
  }
});

test("weights steer the path", () => {
  const g = parse(["....", "....", "...."], (c, r) => (r === 0 && c > 0 && c < 3 ? 10 : 1));
  const p = astar(g, { c: 0, r: 0 }, { c: 3, r: 0 });
  assert.ok(p.every((q) => q.r !== 0 || q.c === 0 || q.c === 3));
});

test("custom heuristic is used", () => {
  const g = parse(["....", "...."]);
  let n = 0;
  astar(g, { c: 0, r: 0 }, { c: 3, r: 1 }, { heuristic: (dc, dr) => (n++, Math.abs(dc) + Math.abs(dr)) });
  assert.ok(n > 0);
});

test("smooth keeps line of sight and never lengthens", () => {
  const g = parse(["........", "..####..", "........", "........"]);
  const p = astar(g, { c: 0, r: 0 }, { c: 7, r: 3 });
  const s = smooth(p, g);
  assert.ok(s.length < p.length);
  assert.deepEqual([s[0], s.at(-1)], [p[0], p.at(-1)]);
  assert.ok(len(s) <= len(p) + 1e-9);
  // every smoothed leg must be walkable along a straight sample
  for (let i = 1; i < s.length; i++) for (let t = 0; t <= 1; t += 0.05) {
    const c = Math.round(s[i - 1].c + (s[i].c - s[i - 1].c) * t), r = Math.round(s[i - 1].r + (s[i].r - s[i - 1].r) * t);
    assert.ok(g.walkable(c, r));
  }
  const around = astar(parse([".#.", "...", "..."]), { c: 0, r: 0 }, { c: 2, r: 0 });
  assert.ok(smooth(around, parse([".#.", "...", "..."])).length >= 3, "wall blocks the shortcut");
});

test("flow field points every reachable cell toward the target", () => {
  const g = parse(["..#..", "..#..", ".....", "#...#"]);
  const f = flowField(g, { c: 4, r: 0 }, { diagonal: true });
  for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) {
    const i = f.index(c, r);
    if (!g.walkable(c, r)) { assert.equal(f.dist[i], Infinity); continue; }
    if (c === 4 && r === 0) { assert.deepEqual([f.dx[i], f.dy[i]], [0, 0]); continue; }
    const j = f.index(c + f.dx[i], r + f.dy[i]);
    assert.ok(f.dist[j] < f.dist[i]);
  }
  const h = parse([".#.", ".#."]);
  const hf = flowField(h, { c: 2, r: 0 });
  assert.equal(hf.dist[hf.index(0, 0)], Infinity);
  assert.deepEqual([hf.dx[hf.index(0, 0)], hf.dy[hf.index(0, 0)]], [0, 0]);
});

test("fromTiles reads a tiles() collider, slopes stay walkable", () => {
  const solid = (c, r) => c === 1 && r < 2;
  const g = grid.fromTiles(tiles({ cols: 3, rows: 3, size: 16, solid, slope: (c, r) => c === 1 && r === 1 }));
  assert.equal(g.walkable(1, 0), false);
  assert.equal(g.walkable(1, 1), true);
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 2, r: 0 }).length, 5);
  assert.deepEqual(g.center(2, 1), { x: 40, y: 24 });
});

test("fromTiled works with data and with tileAt", () => {
  const solid = (gid, props) => gid === 2 || props?.wall;
  const a = grid.fromTiled({ width: 3, height: 1, data: [0, 2, 0] }, solid);
  assert.equal(a.walkable(1, 0), false);
  const b = grid.fromTiled({ width: 2, height: 1, tileAt: (c) => (c ? 7 : 0), props: (gid) => ({ wall: gid === 7 }) }, solid);
  assert.deepEqual([b.walkable(0, 0), b.walkable(1, 0)], [true, false]);
});

test("200x200 search is fast and buffers are reused", () => {
  const g = grid(200, 200, (c, r) => !((c % 4 === 2) && r !== (c * 7) % 200));
  const t = performance.now();
  let p;
  for (let i = 0; i < 5; i++) p = astar(g, { c: 0, r: 0 }, { c: 199, r: 199 }, { diagonal: true });
  assert.ok(p);
  assert.ok(performance.now() - t < 1500, `took ${performance.now() - t}ms`);
  const f = flowField(g, { c: 199, r: 199 }, { diagonal: true });
  assert.ok(f.dist[f.index(0, 0)] < Infinity);
});

test("smooth does not cut through a costly band", () => {
  const rows = ["......", "......", "......", "......"];
  const g = parse(rows, (c) => (c === 2 || c === 3 ? 20 : 1));
  // open lane at the top row avoids nothing here; force detour by a cheap corridor
  const g2 = grid(8, 5, () => true, (c, r) => (r >= 1 && r <= 3 && c >= 2 && c <= 5 ? 50 : 1));
  const p = astar(g2, { c: 0, r: 2 }, { c: 7, r: 2 });
  const s = smooth(p, g2);
  assert.ok(s.every((q) => !(q.r >= 1 && q.r <= 3 && q.c >= 2 && q.c <= 5)), "no waypoint inside the band");
  const cost = (path) => path.reduce((a, q, i) => i ? a + g2.w[q.r * 8 + q.c] : 0, 0);
  assert.ok(s.length > 2, "straight line through the band was refused");
  assert.ok(g && cost(p) > 0);
});

test("weights clamp to >= 1", () => {
  const g = grid(2, 1, () => true, () => 0.1);
  assert.equal(g.w[0], 1);
  g.set(1, 0, true, -3);
  assert.equal(g.w[1], 1);
});

test("maxNodes bounds the search; unreachable 200x200 stays bounded", () => {
  const g = parse(Array.from({ length: 6 }, () => "........"));
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 7, r: 5 }, { maxNodes: 3 }), null);
  assert.ok(astar(g, { c: 0, r: 0 }, { c: 7, r: 5 }, { maxNodes: 1000 }));
  const big = grid(200, 200, (c, r) => c !== 100 || r === -1);
  const t = performance.now();
  assert.equal(astar(big, { c: 0, r: 0 }, { c: 199, r: 0 }, { maxNodes: 5000 }), null);
  assert.ok(performance.now() - t < 500);
});

test("cornerCut:true allows squeezing between diagonal walls", () => {
  const g = parse([".#", "#."]);
  assert.equal(astar(g, { c: 0, r: 0 }, { c: 1, r: 1 }, { diagonal: true, cornerCut: true }).length, 2);
});

test("buffers are reused between searches and flow fields", () => {
  const g = parse(["....", "...."]);
  const seen = g._seen, heap = g._heap;
  astar(g, { c: 0, r: 0 }, { c: 3, r: 1 });
  astar(g, { c: 3, r: 1 }, { c: 0, r: 0 });
  assert.equal(g._seen, seen);
  assert.equal(g._heap, heap);
  const f1 = flowField(g, { c: 0, r: 0 });
  const f2 = flowField(g, { c: 3, r: 1 }, { into: f1 });
  assert.equal(f2, f1);
  assert.equal(f2.dist[f2.index(3, 1)], 0);
  assert.equal(f2.dist[f2.index(0, 0)], 4);
});

test("A* cost equals flow field distance on random weighted grids", () => {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let k = 0; k < 20; k++) {
    const wall = Array.from({ length: 144 }, () => rnd() < 0.25), wt = Array.from({ length: 144 }, () => 1 + Math.floor(rnd() * 5));
    for (const diagonal of [false, true]) {
      const g = grid(12, 12, (c, r) => !wall[r * 12 + c], (c, r) => wt[r * 12 + c]);
      const to = { c: 11, r: 11 };
      wall[143] = false; g.set(11, 11, true);
      const f = flowField(g, to, { diagonal });
      for (let i = 0; i < 20; i++) {
        const from = { c: Math.floor(rnd() * 12), r: Math.floor(rnd() * 12) };
        const p = astar(g, from, to, { diagonal });
        const d = f.dist[f.index(from.c, from.r)];
        if (!p) { assert.equal(d, Infinity); continue; }
        const cost = p.reduce((a, q, j) => j ? a + g.w[q.r * 12 + q.c] * (q.c !== p[j - 1].c && q.r !== p[j - 1].r ? Math.SQRT2 : 1) : 0, 0);
        assert.ok(Math.abs(cost - d) < 1e-3, `${cost} vs ${d}`);
      }
    }
  }
});
