// Arcade physics for Kino canvas games (MIT, no dependencies), layered on world(): gravity, acceleration, drag,
// ground friction, max speed, bounce, pushable boxes, one-way platforms, slopes on tiles(), kinematic platforms that
// carry riders, sub-stepping against tunnelling, and a platformer controller. Not rigid-body physics (no rotation/joints).
// Units: logical units; velocities in units/s, accelerations (gravity, ax, ay, friction) in units/s², step(dtMs) in ms.
// Bodies are entities with `body` and a box collider (other collider shapes use their bounding box).

const EPS = 1e-3;
const cell = (s) => s === "/" ? { h0: 0, h1: 1 } : s === "\\" ? { h0: 1, h1: 0 } : s;

// Options: gravity {x,y}; substeps "auto" (each body takes enough sub-steps that it never moves more than maxStep, default
// half its smallest side; capped at 200 with a one-time console.warn) or a fixed number; restSpeed: impacts slower than this
// do not bounce (default max(20, 2*|g|*substep), stops jitter at rest).
// Slopes are floor-only: ceilings and walls are plain solid tiles. oneWay accepts only "up" (other values are ignored).
// Call step() before reading contacts; keep bodies in the world (add/remove between steps, not during).
export function physics(world, { gravity = { x: 0, y: 980 }, substeps = "auto", maxStep, restSpeed } = {}) {
  let maps = [], warned = false;
  const type = (e) => e.body.type || "dynamic";
  const mass = (e) => e.body.mass ?? 1;

  // Move e by d along axis ("x"|"y"), pushing out of solids, pushing lighter pushables, setting contacts and velocity response.
  function move(e, d, ax) {
    if (!d) return;
    e[ax] += d;
    const sign = d > 0 ? 1 : -1, v = ax === "x" ? "vx" : "vy", bounce = e.body.bounce || 0;
    for (let guard = 0; guard < 8; guard++) {
      const b = world.bounds(e);
      let hit = null, pen = 0;
      for (const { o, s } of world.solids(e, b)) {
        const ox = Math.min(b.x + b.w, s.x + s.w) - Math.max(b.x, s.x), oy = Math.min(b.y + b.h, s.y + s.h) - Math.max(b.y, s.y);
        if (ox <= 1e-6 || oy <= 1e-6) continue;
        if (e._sl && s.y >= b.y + b.h - e._sl && (ax === "x" || b.x + b.w / 2 < s.x || b.x + b.w / 2 > s.x + s.w)) continue; // on a slope the slope owns the ground under the centre: low tiles (<= one tile) are stepped over sideways and ignored beside it
        if (o.oneWay === "up") { if (!(ax === "y" && d > 0 && b.y + b.h - d <= s.y + EPS)) continue; }
        const p = ax === "x" ? (d > 0 ? b.x + b.w - s.x : s.x + s.w - b.x) : (d > 0 ? b.y + b.h - s.y : s.y + s.h - b.y);
        if (p > 0) { hit = o; pen = p; break; }
      }
      if (!hit) return;
      if (hit.body?.pushable && type(hit) === "dynamic" && mass(e) > mass(hit)) {
        const before = hit[ax];
        move(hit, sign * pen, ax);
        if (Math.abs(hit[ax] - before) >= pen - EPS) continue; // moved out of the way
        pen -= Math.abs(hit[ax] - before);
      }
      e[ax] -= sign * pen;
      const c = e.contacts;
      if (ax === "x") { if (d > 0) c.right = true; else c.left = true; }
      else if (d > 0) { c.ground = true; e._gr = true; e.body._on = hit; } else c.ceiling = true;
      const speed = e[v] || 0, rest = restSpeed ?? e._rest ?? 20;
      if (speed * sign > 0) e[v] = (Math.abs(speed) > rest ? -speed * bounce : 0) + 0; // + 0 turns -0 into 0
    }
  }

  // Put the feet on a slope surface under the body centre (snap down only when it was grounded).
  function slope(e, wasG, dx) {
    const b = world.bounds(e), feet = b.y + b.h, cx = b.x + b.w / 2, snap = Math.abs(dx) * 2 + 1;
    let best = null;
    for (const t of maps) {
      const { size, slope: sl } = t.collider, c = Math.floor((cx - t.x) / size);
      for (let r = Math.floor((feet - t.y) / size) - 1; r <= Math.floor((feet - t.y) / size) + 1; r++) {
        const h = sl(c, r) && cell(sl(c, r));
        if (!h) continue;
        const u = Math.max(0, Math.min(1, (cx - t.x - c * size) / size)), sy = t.y + (r + 1) * size - size * (h.h0 + (h.h1 - h.h0) * u), pen = feet - sy;
        if ((pen > 0 || (wasG && (e.vy || 0) >= 0 && pen > -snap)) && pen < size * 1.5 && (!best || sy < best.sy)) best = { sy, pen, size };
      }
    }
    e._sl = best ? best.size : 0;
    if (!best) return;
    e.y -= best.pen; e.contacts.ground = true; e._gr = true; e.body._on = null;
    if ((e.vy || 0) > 0) e.vy = 0;
  }

  // One body, one sub-step of h seconds.
  function integrate(e, h) {
    const b = e.body, wasG = !!e._gr, gs = b.gravityScale ?? 1;
    e._rest = Math.max(20, 2 * Math.hypot(gravity.x, gravity.y) * h);
    e.vx = (e.vx || 0) + (gravity.x * gs + (b.ax || 0)) * h;
    e.vy = (e.vy || 0) + (gravity.y * gs + (b.ay || 0)) * h;
    if (b.drag) { const f = Math.max(0, 1 - b.drag * h); e.vx *= f; e.vy *= f; }
    if (wasG && b.friction) e.vx = Math.sign(e.vx) * Math.max(0, Math.abs(e.vx) - b.friction * h);
    if (b.maxSpeed?.x !== undefined) e.vx = Math.max(-b.maxSpeed.x, Math.min(b.maxSpeed.x, e.vx));
    if (b.maxSpeed?.y !== undefined) e.vy = Math.max(-b.maxSpeed.y, Math.min(b.maxSpeed.y, e.vy));
    e._gr = false; b._on = null;
    const x0 = e.x;
    move(e, e.vx * h, "x");
    move(e, e.vy * h, "y");
    slope(e, wasG, e.x - x0);
  }
  // Sub-step count for one body so |v*h| stays within maxStep.
  function count(e, dt) {
    if (substeps !== "auto") return substeps;
    const bb = world.bounds(e), lim = maxStep ?? 0.5 * Math.min(bb.w, bb.h);
    const n = Math.max(1, Math.ceil(((Math.hypot(e.vx || 0, e.vy || 0) + Math.hypot(gravity.x, gravity.y) * dt) * dt) / lim) || 1);
    if (n > 200 && !warned) { warned = true; console.warn("physics: sub-step cap (200) hit; a body is moving too fast for its size"); }
    return Math.min(200, n);
  }

  return {
    // Replaces world.step for bodies: kinematic platforms move first (carrying riders), then each dynamic body sub-steps on
    // its own, then collide events fire.
    step(dtMs) {
      const dt = dtMs / 1000, all = world.colliders(), list = all.filter((e) => e.body);
      maps = all.filter((e) => e.collider.type === "tiles" && e.collider.slope);
      for (const e of all) e.contacts = { ground: false, ceiling: false, left: false, right: false };
      world.index((e) => !!e.body && type(e) !== "static");
      for (const k of list) if (type(k) === "kinematic") {
        const n = count(k, dt), h = dt / n;
        for (let i = 0; i < n; i++) {
          const dx = (k.vx || 0) * h, dy = (k.vy || 0) * h;
          k.x += dx; k.y += dy;
          for (const r of list) if (r.body._on === k) { move(r, dx, "x"); move(r, dy, "y"); }
        }
      }
      for (const e of list) if (type(e) === "dynamic") { const n = count(e, dt); for (let i = 0; i < n; i++) integrate(e, dt / n); }
      world.index();
      world.step(0, false);
    },
  };
}

// Platformer input helper: call move/jump from input, update(dtMs) once per frame before physics.step.
export function controller(e, { jumpSpeed, coyoteMs = 100, bufferMs = 120, runAccel = 0, runMax = Infinity }) {
  let dir = 0, coyote = 0, buffer = 0;
  return {
    jump() { buffer = bufferMs; },
    move(d) { dir = Math.sign(d); },
    update(dt) {
      coyote = e.contacts.ground ? coyoteMs : Math.max(0, coyote - dt);
      if (buffer > 0 && coyote > 0) { e.vy = -jumpSpeed; buffer = 0; coyote = 0; e.contacts.ground = false; e._gr = false; }
      buffer = Math.max(0, buffer - dt);
      e.body.ax = dir && !(dir * (e.vx || 0) >= runMax) ? dir * runAccel : 0;
    },
  };
}
