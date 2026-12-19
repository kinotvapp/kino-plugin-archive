// Scene for Kino canvas games (MIT, no dependencies): named render layers (order, parallax, visibility, alpha)
// and simple colliders (box, circle, sprite hitbox, tile grid) with collision groups/masks, triggers vs solids,
// enter/stay/exit events, queries and a uniform-grid broadphase. Not a physics engine.
// Coordinates are logical units, y grows down; an entity's x,y is its top-left.

export const box = ({ w, h, offX = 0, offY = 0 } = {}) => ({ type: "box", w, h, offX, offY });
export const circle = ({ r, offX = 0, offY = 0 }) => ({ type: "circle", r, offX, offY });
export const fromHitbox = (sheet, frameIndex) => {
  const { x, y, w, h } = sheet.hitbox(frameIndex);
  return box({ w, h, offX: x, offY: y });
};
// slope(col,row) -> null | "/" | "\\" | { h0, h1 }: slope cells are not solid here; physics() handles them.
export const tiles = ({ cols, rows, size, solid, slope }) => ({ type: "tiles", cols, rows, size, solid, slope });

const match = (a, b) => !!(a.group && b.group && a.collidesWith?.includes(b.group) && b.collidesWith?.includes(a.group));
const isStatic = (e) => e.collider?.type === "tiles" || (e.solid && e.vx === undefined && e.vy === undefined);

// Shapes: { k: "box", x, y, w, h } | { k: "circle", x, y, r } (x,y = centre). Tiles expand to cell boxes.
function shapeOf(e) {
  const c = e.collider;
  if (c.type === "circle") return { k: "circle", x: e.x + c.offX, y: e.y + c.offY, r: c.r };
  return { k: "box", x: e.x + c.offX, y: e.y + c.offY, w: c.w ?? e.w, h: c.h ?? e.h };
}
const bounds = (s) => s.k === "circle" ? { x: s.x - s.r, y: s.y - s.r, w: 2 * s.r, h: 2 * s.r } : s;
function entityBounds(e) {
  const c = e.collider;
  return c.type === "tiles" ? { x: e.x, y: e.y, w: c.cols * c.size, h: c.rows * c.size } : bounds(shapeOf(e));
}
// Solid cells touching `b` (a bounds rect), as box shapes.
function cellsNear(e, b) {
  const { cols, rows, size, solid } = e.collider, out = [];
  const c0 = Math.max(0, Math.floor((b.x - e.x) / size)), c1 = Math.min(cols - 1, Math.floor((b.x + b.w - e.x) / size));
  const r0 = Math.max(0, Math.floor((b.y - e.y) / size)), r1 = Math.min(rows - 1, Math.floor((b.y + b.h - e.y) / size));
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++)
    if (solid(c, r) && !e.collider.slope?.(c, r)) out.push({ k: "box", x: e.x + c * size, y: e.y + r * size, w: size, h: size });
  return out;
}
const grow = (s, k) => !k ? s : s.k === "circle" ? { ...s, r: s.r + k } : { ...s, x: s.x - k, y: s.y - k, w: s.w + 2 * k, h: s.h + 2 * k };
const shapesOf = (e, near) => e.collider.type === "tiles" ? cellsNear(e, near) : [shapeOf(e)];

// Penetration of a into b as { nx, ny, pen } (normal points from b toward a), or null when apart/touching.
function penetration(a, b) {
  if (a.k === "circle" && b.k === "box") return circleBox(a, b);
  if (a.k === "box" && b.k === "circle") { const p = circleBox(b, a); return p && { nx: -p.nx, ny: -p.ny, pen: p.pen }; }
  if (a.k === "circle") {
    const dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy), pen = a.r + b.r - d;
    if (pen <= 0) return null;
    return d ? { nx: dx / d, ny: dy / d, pen } : { nx: 0, ny: -1, pen };
  }
  return boxBox(a, b);
}
function boxBox(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= 0 || oy <= 0) return null;
  if (ox < oy) return { nx: a.x + a.w / 2 < b.x + b.w / 2 ? -1 : 1, ny: 0, pen: ox };
  return { nx: 0, ny: a.y + a.h / 2 < b.y + b.h / 2 ? -1 : 1, pen: oy };
}
function circleBox(c, b) {
  const px = Math.max(b.x, Math.min(c.x, b.x + b.w)), py = Math.max(b.y, Math.min(c.y, b.y + b.h));
  const dx = c.x - px, dy = c.y - py, d = Math.hypot(dx, dy);
  if (d >= c.r) return null;
  if (d > 0) return { nx: dx / d, ny: dy / d, pen: c.r - d };
  return boxBox(bounds(c), b); // centre inside the box: fall back to the circle's bounding box
}

// Distance along unit axis (dx,dy) from (ox,oy) to shape s within maxDist, or null.
function rayHit(ox, oy, dx, dy, s, maxDist) {
  let t;
  if (s.k === "circle") {
    const px = ox - s.x, py = oy - s.y, b = px * dx + py * dy, c = px * px + py * py - s.r * s.r, disc = b * b - c;
    if (disc < 0) return null;
    t = -b - Math.sqrt(disc);
    if (t < 0) { if (c > 0) return null; t = 0; }
  } else {
    let t0 = 0, t1 = Infinity;
    for (const [o, d, lo, hi] of [[ox, dx, s.x, s.x + s.w], [oy, dy, s.y, s.y + s.h]]) {
      if (d === 0) { if (o < lo || o > hi) return null; continue; }
      const a = (lo - o) / d, b = (hi - o) / d;
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 > t1) return null;
    t = t0;
  }
  return t <= maxDist ? t : null;
}
const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

// skin: solid pairs within this gap count as touching (contacts/stay persist while resting) without being pushed.
const ZERO = { x: 0, y: 0 };
// ySort: 'bottom' sorts by y + h (feet) instead of y; the default sorts by y.
export function world({ layers = [], cell = 64, skin = 0.5, ySort = "top" } = {}) {
  const L = new Map(layers.map((l) => [l.name, { parallax: 1, visible: true, alpha: 1, ...l }]));
  const declared = new Map(layers.map((l) => [l.name, l]));
  const ents = [], listeners = [], buf = [];
  let ordered = null;
  const key = ySort === "bottom" ? (e) => e.y + (e.h || 0) : (e) => e.y;
  let nextId = 1, prev = new Map();

  // Cached; rebuilt after add/remove (set e.collider before add()).
  let cols = null, sidx = null;
  const colliders = () => cols ||= ents.filter((e) => e.collider);
  const grid = (list) => {
    const g = new Map();
    for (const e of list) {
      const b = entityBounds(e);
      for (let cx = Math.floor(b.x / cell); cx <= Math.floor((b.x + b.w) / cell); cx++)
        for (let cy = Math.floor(b.y / cell); cy <= Math.floor((b.y + b.h) / cell); cy++) {
          const k = cx + "," + cy;
          (g.get(k) || g.set(k, []).get(k)).push(e);
        }
    }
    return g;
  };
  // Candidate pairs: share a grid cell, groups match both ways, bounds overlap. Each pair once.
  function broadphase() {
    const seen = new Set(), out = [];
    for (const bucket of grid(colliders()).values())
      for (let i = 0; i < bucket.length; i++) for (let j = i + 1; j < bucket.length; j++) {
        const a = bucket[i], b = bucket[j];
        if (!match(a, b)) continue;
        const k = a._id < b._id ? a._id + "-" + b._id : b._id + "-" + a._id;
        if (seen.has(k)) continue;
        seen.add(k);
        const ba = entityBounds(a), bb = entityBounds(b);
        if (ba.x - skin < bb.x + bb.w && bb.x - skin < ba.x + ba.w && ba.y - skin < bb.y + bb.h && bb.y - skin < ba.y + ba.h) out.push([a, b]);
      }
    return out;
  }
  // Velocity is left to the game: it reads `contacts` and zeroes its own vy/vx (gravity re-penetrates each step).
  const contact = (e, nx, ny) => {
    if (ny < 0) e.contacts.ground = true; else if (ny > 0) e.contacts.ceiling = true;
    if (nx < 0) e.contacts.right = true; else if (nx > 0) e.contacts.left = true;
  };
  // Resolve one solid pair; returns true when they overlapped (before the push).
  // keep: count pairs within the contact skin as overlapping even though nothing is pushed (events under physics()).
  function resolve(a, b, push, keep) {
    const k = push || keep ? skin : 0, near = bounds(grow(entityBounds(b), k)), nearA = bounds(grow(entityBounds(a), k));
    let hit = false;
    for (const sa of shapesOf(a, near)) for (const sb of shapesOf(b, nearA)) {
      const p0 = penetration(grow(sa, k), sb);
      const p = p0 && { ...p0, pen: p0.pen - k };
      if (p0) hit = true;
      if (!p0 || !push) continue;
      if (a.oneWay === "up" || b.oneWay === "up") { // one-way: push the other entity up only if it was above the platform last step
        const pa = a.oneWay === "up", m = pa ? b : a, sm = pa ? sb : sa, sp = pa ? sa : sb, bm = bounds(sm);
        if (!((pa ? p0.ny > 0 : p0.ny < 0) && bm.y + bm.h - (m.y - (m._py ?? m.y)) <= sp.y + skin + 0.001)) continue;
      }
      const touch = p0;
      const sa_ = isStatic(a), sb_ = isStatic(b);
      if (sa_ && sb_) continue;
      const f = sa_ ? 0 : sb_ ? 1 : 0.5;
      const m = Math.max(0, p.pen);
      a.x += p.nx * m * f; a.y += p.ny * m * f; contact(a, touch.nx, touch.ny);
      b.x -= p.nx * m * (1 - f); b.y -= p.ny * m * (1 - f); contact(b, -touch.nx, -touch.ny);
      // later shapes of this pair see the moved positions
      if (a.collider.type !== "tiles") sa.x = shapeOf(a).x, sa.y = shapeOf(a).y;
    }
    return hit;
  }

  const w = {
    add(e) {
      cols = null; e._id = nextId++; e.z ??= 0; e.contacts = { ground: false, ceiling: false, left: false, right: false };
      ents.push(e); return e;
    },
    remove(e) { cols = null; const i = ents.indexOf(e); if (i >= 0) ents.splice(i, 1); },
    onCollide(cb) { listeners.push(cb); },
    broadphase,
    // Solid box shapes (other than e) that e collides with near the rect `near`: [{ o, s }]. Used by physics().
    // With an index (see index()) only entities in the grid cells around `near` plus the movers are tested.
    solids(e, near) {
      const out = [];
      let cand = colliders();
      if (sidx) {
        cand = sidx.movers.slice(); const seen = new Set();
        for (let cx = Math.floor(near.x / cell); cx <= Math.floor((near.x + near.w) / cell); cx++)
          for (let cy = Math.floor(near.y / cell); cy <= Math.floor((near.y + near.h) / cell); cy++)
            for (const o of sidx.g.get(cx + "," + cy) || []) if (!seen.has(o)) { seen.add(o); cand.push(o); }
      }
      for (const o of cand) if (o !== e && o.solid && !o.trigger && match(e, o)) for (const s of shapesOf(o, near)) if (s.k === "box") out.push({ o, s });
      return out;
    },
    // Index the non-movers once (physics() does this at the start of each step); index() with no argument drops it.
    index(isMover) { sidx = isMover ? { g: grid(colliders().filter((e) => !isMover(e))), movers: colliders().filter(isMover) } : null; },
    bounds: entityBounds,
    colliders,
    // solve = false: only events (no movement, no contact reset, no push); physics() moves bodies itself.
    step(dtMs, solve = true) {
      const dt = dtMs / 1000;
      if (solve) for (const e of ents) {
        e.contacts = { ground: false, ceiling: false, left: false, right: false };
        e._py = e.y;
        if (!isStatic(e)) { e.x += (e.vx || 0) * dt; e.y += (e.vy || 0) * dt; }
      }
      const cur = new Map();
      for (const [a, b] of broadphase()) {
        const both = a.solid && b.solid && !a.trigger && !b.trigger;
        if (resolve(a, b, solve && both, !solve && both)) cur.set(a._id < b._id ? a._id + "-" + b._id : b._id + "-" + a._id, [a, b]);
      }
      for (const [k, [a, b]] of cur) for (const cb of listeners) cb(a, b, prev.has(k) ? "stay" : "enter");
      for (const [k, [a, b]] of prev) if (!cur.has(k)) for (const cb of listeners) cb(a, b, "exit");
      prev = cur;
    },
    overlapping(e) {
      if (!e.collider) return [];
      return colliders().filter((o) => o !== e && (!e.group || !o.group || match(e, o)) && resolve(e, o, false));
    },
    at(x, y) {
      const p = { k: "box", x, y, w: 0, h: 0 };
      return colliders().filter((e) => shapesOf(e, { x, y, w: 0, h: 0 }).some((s) =>
        s.k === "circle" ? Math.hypot(x - s.x, y - s.y) < s.r : x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h));
    },
    // Brute force over every solid collider; fine for scenes of a few hundred entities.
    raycast(x, y, dir, maxDist, maskGroups, exclude) {
      const [dx, dy] = DIRS[dir];
      const ray = { x: Math.min(x, x + dx * maxDist), y: Math.min(y, y + dy * maxDist), w: Math.abs(dx) * maxDist, h: Math.abs(dy) * maxDist };
      let best = null;
      for (const e of colliders()) {
        if (e === exclude || (Array.isArray(exclude) && exclude.includes(e)) || !e.solid || e.trigger || (maskGroups && !maskGroups.includes(e.group))) continue;
        for (const s of shapesOf(e, ray)) {
          const d = rayHit(x, y, dx, dy, s, maxDist);
          if (d !== null && (!best || d < best.dist)) best = { entity: e, dist: d };
        }
      }
      return best;
    },
    // A layer declared at construction keeps its own settings; addLayer only fills what it did not set. Returns the stored layer.
    addLayer(l) { L.set(l.name, { parallax: 1, visible: true, alpha: 1, ...l, ...declared.get(l.name) }); ordered = null; return L.get(l.name); },
    setLayer(name, patch) { Object.assign(L.get(name), patch); ordered = null; },
    // No arrays are created per frame: layers are sorted once, entities gather into one reused buffer and insertion-sort in place.
    /** Layers in draw order (read-only; change them with setLayer). */
    layers() { return ordered ||= [...L.values()].sort((a, b) => a.order - b.order); },
    draw(ctx, cam = ZERO) {
      const ls = w.layers();
      for (let li = 0; li < ls.length; li++) {
        const l = ls[li];
        if (!l.visible) continue;
        buf.length = 0;
        for (let i = 0; i < ents.length; i++) if (ents[i].layer === l.name && ents[i].sprite) buf.push(ents[i]);
        for (let i = 1; i < buf.length; i++) {
          const e = buf[i], ky = key(e);
          let j = i - 1;
          while (j >= 0 && (buf[j].z > e.z || (buf[j].z === e.z && key(buf[j]) > ky))) { buf[j + 1] = buf[j]; j--; }
          buf[j + 1] = e;
        }
        ctx.save();
        ctx.globalAlpha = l.alpha;
        ctx.translate(-cam.x * l.parallax, -cam.y * l.parallax);
        for (let i = 0; i < buf.length; i++) {
          const e = buf[i];
          if (e.sprite.draw) e.sprite.draw(ctx, e.x, e.y);
          else ctx.drawImage(e.sprite, e.x, e.y, e.w, e.h);
        }
        ctx.restore();
      }
    },
  };
  return w;
}
