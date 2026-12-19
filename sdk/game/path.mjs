// Pathfinding for Kino canvas games (MIT, no dependencies): grids, A* (4/8-way, weights, no corner
// cutting), line-of-sight smoothing and flow fields. Typed-array binary heap and per-grid reusable
// buffers, so repeated searches allocate only the returned path.
//
// Cells are { c, r } (column, row). Weights are step-cost multipliers for ENTERING a cell; they are clamped to >= 1
// (the heuristics are only admissible that way). Search state lives on the grid, so searches on one grid are not
// re-entrant. Smoothing treats the agent as a point: it needs no clearance beyond the cells on the line.
const SQRT2 = Math.SQRT2;
const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const D8 = [...D4, [1, 1], [-1, 1], [1, -1], [-1, -1]];

// Min-heap of (key, value) in typed arrays; grows by doubling.
class Heap {
  constructor(n = 256) { this.k = new Float64Array(n); this.v = new Int32Array(n); this.n = 0; }
  clear() { this.n = 0; }
  push(key, val) {
    if (this.n === this.k.length) {
      const k = new Float64Array(this.n * 2), v = new Int32Array(this.n * 2);
      k.set(this.k); v.set(this.v); this.k = k; this.v = v;
    }
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.k[p] <= key) break;
      this.k[i] = this.k[p]; this.v[i] = this.v[p]; i = p;
    }
    this.k[i] = key; this.v[i] = val;
  }
  pop() { // returns the value with the smallest key
    const { k, v } = this, out = v[0];
    const key = k[--this.n], val = v[this.n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.n) break;
      if (c + 1 < this.n && k[c + 1] < k[c]) c++;
      if (k[c] >= key) break;
      k[i] = k[c]; v[i] = v[c]; i = c;
    }
    if (this.n) { k[i] = key; v[i] = val; }
    return out;
  }
}

/** grid(cols, rows, walkable(c,r), cost?(c,r)) -> grid. Walkability and costs are baked once; use set() to change them. */
export function grid(cols, rows, walkable, cost, { size = 1, x = 0, y = 0 } = {}) {
  const n = cols * rows, ok = new Uint8Array(n), w = new Float32Array(n).fill(1);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    ok[i] = walkable(c, r) ? 1 : 0;
    if (cost) w[i] = Math.max(1, cost(c, r) || 1);
  }
  const g = {
    cols, rows, size, x, y, ok, w,
    inside: (c, r) => c >= 0 && r >= 0 && c < cols && r < rows,
    walkable: (c, r) => c >= 0 && r >= 0 && c < cols && r < rows && ok[r * cols + c] === 1,
    set(c, r, isWalkable, weight) { const i = r * cols + c; ok[i] = isWalkable ? 1 : 0; if (weight !== undefined) w[i] = Math.max(1, weight || 1); },
    center: (c, r) => ({ x: x + (c + 0.5) * size, y: y + (r + 0.5) * size }),
    cellAt: (px, py) => ({ c: Math.floor((px - x) / size), r: Math.floor((py - y) / size) }),
    _gen: 0, _heap: new Heap(), _g: new Float32Array(n), _par: new Int32Array(n), _seen: new Int32Array(n), _done: new Int32Array(n),
  };
  return g;
}

/** From world.mjs tiles({cols,rows,size,solid,slope?}); slope cells stay walkable. `origin` = the entity's {x,y}. */
grid.fromTiles = (col, origin) =>
  grid(col.cols, col.rows, (c, r) => !col.solid(c, r) || !!col.slope?.(c, r), null, { size: col.size, x: origin?.x || 0, y: origin?.y || 0 });

/**
 * From a Tiled-style tile layer: { width, height, data: number[] | tileAt(col,row), props?(gid) }.
 * `solid(gid, props)` is called for every non-empty gid (flip flags and hex bit stripped); gid 0 is always walkable.
 */
grid.fromTiled = (layer, solid, opts) => {
  const { width, height, data, tileAt, props } = layer;
  return grid(width, height, (c, r) => {
    const gid = ((tileAt ? tileAt(c, r) : data[r * width + c]) || 0) & 0x0fffffff;
    return gid === 0 || !solid(gid, props?.(gid));
  }, null, opts);
};

const octile = (dc, dr) => { dc = Math.abs(dc); dr = Math.abs(dr); return dc + dr + (SQRT2 - 2) * Math.min(dc, dr); };
const manhattan = (dc, dr) => Math.abs(dc) + Math.abs(dr);

// A diagonal step is allowed only when both orthogonal neighbours are walkable (no corner cutting).
const diagOk = (g, c, r, dc, dr) => g.walkable(c + dc, r) && g.walkable(c, r + dr);

/** A*: from/to are {c,r}. Returns [{c,r}, ...] including both ends, or null when unreachable. */
export function astar(g, from, to, { diagonal = false, cornerCut = false, heuristic, maxNodes = Infinity } = {}) {
  if (!g.walkable(from.c, from.r) || !g.walkable(to.c, to.r)) return null;
  const { cols, ok, w, _g: gs, _par: par, _seen: seen, _done: done, _heap: heap } = g;
  const h = heuristic || (diagonal ? octile : manhattan), dirs = diagonal ? D8 : D4;
  const gen = ++g._gen, s = from.r * cols + from.c, t = to.r * cols + to.c;
  let expanded = 0;
  heap.clear(); gs[s] = 0; par[s] = -1; seen[s] = gen;
  heap.push(h(to.c - from.c, to.r - from.r), s);
  while (heap.n) {
    const i = heap.pop();
    if (done[i] === gen) continue;
    done[i] = gen;
    if (++expanded > maxNodes) return null;
    if (i === t) {
      const path = [];
      for (let j = t; j !== -1; j = par[j]) path.push({ c: j % cols, r: (j / cols) | 0 });
      return path.reverse();
    }
    const c = i % cols, r = (i / cols) | 0;
    for (let d = 0; d < dirs.length; d++) {
      const dc = dirs[d][0], dr = dirs[d][1], nc = c + dc, nr = r + dr;
      if (!g.walkable(nc, nr)) continue;
      const diag = dc !== 0 && dr !== 0;
      if (diag && !cornerCut && !diagOk(g, c, r, dc, dr)) continue;
      const j = nr * cols + nc;
      if (done[j] === gen) continue;
      const ng = gs[i] + w[j] * (diag ? SQRT2 : 1);
      if (seen[j] === gen && ng >= gs[j]) continue;
      seen[j] = gen; gs[j] = ng; par[j] = i;
      heap.push(ng + h(to.c - nc, to.r - nr) - ng * 1e-9, j); // tie-break: prefer deeper nodes
    }
  }
  return null;
}

// Bresenham walk between two cells; every cell touched (and both side cells on diagonal steps) must be walkable.
// Returns the summed entry cost along the line, or -1 when blocked.
function lineCost(g, a, b) {
  let c = a.c, r = a.r, total = 0;
  const dc = Math.abs(b.c - c), dr = Math.abs(b.r - r), sc = c < b.c ? 1 : -1, sr = r < b.r ? 1 : -1;
  let e = dc - dr;
  while (c !== b.c || r !== b.r) {
    const e2 = 2 * e, mc = e2 > -dr, mr = e2 < dc;
    if (mc && mr && !diagOk(g, c, r, sc, sr)) return -1;
    if (mc) { e -= dr; c += sc; }
    if (mr) { e += dc; r += sr; }
    if (!g.walkable(c, r)) return -1;
    total += g.w[r * g.cols + c] * (mc && mr ? SQRT2 : 1);
  }
  return total;
}

/** Drops waypoints that have a clear straight line, but only when the line is no costlier than the A* sub-path it replaces (weights stay meaningful). */
export function smooth(path, g) {
  if (!path || path.length < 3) return path;
  const cum = new Float64Array(path.length);
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1], q = path[i];
    cum[i] = cum[i - 1] + g.w[q.r * g.cols + q.c] * (p.c !== q.c && p.r !== q.r ? SQRT2 : 1);
  }
  const out = [path[0]], ok = (a, i) => { const l = lineCost(g, path[a], path[i]); return l >= 0 && l <= cum[i] - cum[a] + 1e-6; };
  let a = 0;
  for (let i = 2; i < path.length; i++) if (!ok(a, i)) { out.push(path[i - 1]); a = i - 1; }
  out.push(path[path.length - 1]);
  return out;
}

/**
 * Dijkstra from `target` ({c,r}) over the whole grid. Returns { dx, dy (Int8Array, step toward the target, 0,0 at
 * the target and on unreachable cells), dist (Float32Array, Infinity when unreachable), index(c,r) }.
 * Pass a previous result as `into` to reuse its buffers (moving targets).
 */
export function flowField(g, target, { diagonal = false, cornerCut = false, into } = {}) {
  const { cols, rows, w } = g, n = cols * rows, heap = g._heap, dirs = diagonal ? D8 : D4;
  const field = into && into.dist.length === n && into.cols === cols ? into
    : { dx: new Int8Array(n), dy: new Int8Array(n), dist: new Float32Array(n), cols, rows, index: (c, r) => r * cols + c, _done: new Uint8Array(n) };
  const { dx, dy, dist, _done: done } = field;
  dx.fill(0); dy.fill(0); dist.fill(Infinity); done.fill(0);
  if (!g.walkable(target.c, target.r)) return field;
  heap.clear();
  const t = target.r * cols + target.c;
  dist[t] = 0; heap.push(0, t);
  while (heap.n) {
    const i = heap.pop();
    if (done[i]) continue;
    done[i] = 1;
    const c = i % cols, r = (i / cols) | 0;
    for (let d = 0; d < dirs.length; d++) {
      const mc = dirs[d][0], mr = dirs[d][1], nc = c + mc, nr = r + mr;
      if (!g.walkable(nc, nr)) continue;
      const diag = mc !== 0 && mr !== 0;
      if (diag && !cornerCut && !diagOk(g, c, r, mc, mr)) continue;
      const j = nr * cols + nc;
      // Cost of walking j -> i is the weight of entering i.
      const nd = dist[i] + w[i] * (diag ? SQRT2 : 1);
      if (nd < dist[j]) { dist[j] = nd; dx[j] = -mc; dy[j] = -mr; heap.push(nd, j); }
    }
  }
  return field;
}
