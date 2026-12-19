// Optional rigid-body physics for Kino canvas games (MIT). A thin adapter over the vendored planck.js 1.5.1 (Box2D, MIT,
// ./vendor/planck): you work in the kit's logical pixels (y grows down), it converts to metres with `pixelsPerMeter`.
// Opt-in: games made with `init --kind game --with rigid` carry it; import it as "./kit/rigid.mjs" (index.mjs never does).
// All positions are body centres (like circle/polygon); `attach` converts to a kit entity's top-left when it has w and h.
// Steps at a fixed 60 Hz from an accumulator, so pass the loop's dt: while the game is paused the loop gives none.
// Units: every length (positions, sizes, joint lengths/limits, prismatic motor speed in px/s) is in pixels; angles are RADIANS;
// forces and torques (maxForce, maxMotorForce, maxMotorTorque) stay in Box2D units (N, N*m, metres and kilograms), frequencyHz in Hz.
// Contact callbacks run right AFTER each fixed step (the world is unlocked): you may spawn or remove bodies and joints in them.
import { World, Vec2, Box, Circle, Polygon, Edge, Chain, RevoluteJoint, DistanceJoint, PrismaticJoint, WeldJoint, RopeJoint, MouseJoint } from "./vendor/planck/planck.mjs";

const STEP_MS = 1000 / 60, MAX_FRAME_MS = 250;

export function rigidWorld({ gravity = { x: 0, y: 10 }, pixelsPerMeter = 32, velocityIterations = 8, positionIterations = 3 } = {}) {
  const ppm = pixelsPerMeter;
  const world = new World({ gravity: Vec2(gravity.x, gravity.y) });
  const m = (px) => px / ppm;
  const v = (x, y) => Vec2(x / ppm, y / ppm);
  const pt = (p) => v(p.x, p.y);
  const attached = new Map(); // body -> entity (or sprite)
  const begins = [], ends = [], pending = [], prev = new Map(); // prev: body -> pose before the last fixed step
  let acc = 0;

  const pose = (b) => ({ x: b.x, y: b.y, angle: b.angle });
  const entityOf = (body) => attached.get(body) ?? body.getUserData() ?? body;
  const flush = () => { while (pending.length) { const [list, a, b, c] = pending.shift(); for (const cb of list) cb(a, b, c); } };
  // Events raised while the world steps are queued (planck locks the world then) and delivered when it is unlocked again.
  const hook = (event, list) => world.on(event, (c) => {
    pending.push([list, entityOf(c.getFixtureA().getBody()), entityOf(c.getFixtureB().getBody()), c]);
    if (!world.isLocked()) flush();
  });
  hook("begin-contact", begins);
  hook("end-contact", ends);

  const make = (x, y, defaultType, opts, shapes) => {
    const { type = defaultType, density = 1, friction = 0.3, restitution = 0, fixedRotation = false, bullet = false, sensor = false, angle = 0, userData = null } = opts;
    const body = world.createBody({ type, position: v(x, y), angle, fixedRotation, bullet, userData });
    for (const shape of [].concat(shapes)) body.createFixture({ shape, density: type === "dynamic" ? density : 0, friction, restitution, isSensor: sensor });
    // Pixel views of the body (planck keeps metres); x, y are the centre.
    Object.defineProperties(body, {
      x: { get: () => body.getPosition().x * ppm },
      y: { get: () => body.getPosition().y * ppm },
      angle: { get: () => body.getAngle() },
    });
    return body;
  };

  const rows = (grid) => { // merge solid cells: horizontal runs per row, then identical runs on consecutive rows
    const open = new Map(), out = [];
    for (let r = 0; r < grid.rows; r++) {
      const seen = new Set();
      for (let c = 0; c < grid.cols; c++) {
        if (!grid.solid(c, r)) continue;
        let e = c; while (e + 1 < grid.cols && grid.solid(e + 1, r)) e++;
        const key = `${c}-${e}`, run = open.get(key);
        seen.add(key);
        if (run && run.r1 === r - 1) run.r1 = r; else { const n = { c0: c, c1: e, r0: r, r1: r }; open.set(key, n); out.push(n); }
        c = e;
      }
      for (const k of [...open.keys()]) if (!seen.has(k)) open.delete(k);
    }
    return out;
  };

  const LENGTHS = ["length", "minLength", "maxLength", "lowerTranslation", "upperTranslation"];
  const px = (def, ...more) => { const o = { ...def }; for (const k of [...LENGTHS, ...more]) if (typeof o[k] === "number") o[k] = m(o[k]); return o; };
  const joint = (J, def, a, b, ...rest) => world.createJoint(new J(def, a, b, ...rest));
  const gap = (j) => { const p = j.getAnchorA(), q = j.getAnchorB(); return Math.hypot(p.x - q.x, p.y - q.y) * ppm; };
  const anchors = (a, b, pa, pb) => ({ localAnchorA: a.getLocalPoint(pt(pa)), localAnchorB: b.getLocalPoint(pt(pb)) });

  const api = {
    world,
    box: (x, y, w, h, opts = {}) => make(x, y, "dynamic", opts, Box(m(w) / 2, m(h) / 2)),
    circle: (x, y, r, opts = {}) => make(x, y, "dynamic", opts, Circle(m(r))),
    polygon: (x, y, points, opts = {}) => make(x, y, "dynamic", opts, Polygon(points.map((p) => v(p.x, p.y)))), // convex, at most 8 points, relative to (x, y)
    edge: (x1, y1, x2, y2, opts = {}) => make(0, 0, "static", opts, Edge(v(x1, y1), v(x2, y2))),
    chain: (points, loop = false, opts = {}) => make(0, 0, "static", opts, Chain(points.map((p) => v(p.x, p.y)), loop)),
    /**
     * A static body from a world.mjs `tiles()` collider; `x`, `y` place the grid's top-left. Only solid cells exist.
     * Solid cells merge into boxes (runs per row, equal runs on consecutive rows). Box2D can snag a sliding body on the
     * seams between those boxes ("ghost collisions"); keep dynamic bodies round-ish or use `chain` outlines for fast sliders.
     */
    fromTiles(grid, { x = 0, y = 0, ...opts } = {}) {
      const s = grid.size;
      const shapes = rows(grid).map((r) => Box(m((r.c1 - r.c0 + 1) * s) / 2, m((r.r1 - r.r0 + 1) * s) / 2, v((r.c0 + r.c1 + 1) * s / 2, (r.r0 + r.r1 + 1) * s / 2), 0));
      return make(x, y, "static", opts, shapes);
    },
    joint: {
      // opts: lowerAngle, upperAngle (radians), enableLimit, enableMotor, motorSpeed (rad/s), maxMotorTorque.
      revolute: (a, b, anchor, opts = {}) => joint(RevoluteJoint, opts, a, b, pt(anchor)),
      // opts (px): length, minLength, maxLength; frequencyHz, dampingRatio.
      distance(a, b, anchorA, anchorB, opts = {}) {
        const j = joint(DistanceJoint, px(opts), a, b, pt(anchorA), pt(anchorB));
        return Object.defineProperty(j, "length", { get: () => gap(j) }); // current anchor separation, px
      },
      // opts (px): lowerTranslation, upperTranslation, motorSpeed (px/s); enableLimit, enableMotor, maxMotorForce.
      prismatic(a, b, anchor, axis, opts = {}) {
        const j = joint(PrismaticJoint, px(opts, "motorSpeed"), a, b, pt(anchor), Vec2(axis.x, axis.y));
        return Object.defineProperty(j, "translation", { get: () => j.getJointTranslation() * ppm }); // px along the axis
      },
      weld: (a, b, anchor, opts = {}) => joint(WeldJoint, opts, a, b, pt(anchor)),
      // maxLength in px: the anchors never get farther apart than this.
      rope(a, b, anchorA, anchorB, maxLength, opts = {}) {
        const j = joint(RopeJoint, { ...px(opts), ...anchors(a, b, anchorA, anchorB), maxLength: m(maxLength) }, a, b);
        return Object.defineProperty(j, "length", { get: () => gap(j) });
      },
      // Drag a body toward a point: `moveTo(x, y)` in px moves the target. maxForce in Box2D units (default 1000 x mass).
      mouse(ground, body, target, opts = {}) {
        const j = joint(MouseJoint, { maxForce: 1000 * body.getMass(), ...opts }, ground, body, pt(target));
        j.moveTo = (x, y) => j.setTarget(v(x, y));
        return j;
      },
    },
    /** Safe anywhere, also inside a contact callback. The body is destroyed first so its onEnd events still see its entity. */
    remove(body) {
      world.destroyBody(body);
      attached.delete(body);
      prev.delete(body);
    },
    onBegin: (cb) => { begins.push(cb); },
    onEnd: (cb) => { ends.push(cb); },
    /** After every step the body's position (and angle) are written to [entity]: x, y = top-left when it has w and h, else the centre. */
    attach(body, entity) { attached.set(body, entity); prev.set(body, pose(body)); return entity; },
    /** 0..1: how far the accumulator is into the next fixed step. Pass it to `sync` in draw to smooth non-60 Hz displays. */
    get alpha() { return acc / STEP_MS; },
    /** Writes attached entities; `sync(alpha)` blends the previous and current pose (step() itself syncs with alpha 1). */
    sync(alpha = 1) {
      for (const [body, e] of attached) {
        const p = prev.get(body) ?? pose(body), c = pose(body);
        const hasSize = typeof e.w === "number" && typeof e.h === "number";
        e.x = p.x + (c.x - p.x) * alpha - (hasSize ? e.w / 2 : 0);
        e.y = p.y + (c.y - p.y) * alpha - (hasSize ? e.h / 2 : 0);
        e.angle = p.angle + (c.angle - p.angle) * alpha;
      }
    },
    /** Fixed 60 Hz: any dt gives the same result as the same total time in even steps. A stall longer than 250 ms is clamped. */
    step(dtMs) {
      acc += Math.min(Math.max(dtMs, 0), MAX_FRAME_MS);
      while (acc >= STEP_MS - 1e-6) {
        for (const body of attached.keys()) prev.set(body, pose(body));
        world.step(STEP_MS / 1000, velocityIterations, positionIterations);
        acc = Math.max(0, acc - STEP_MS);
        flush();
      }
      api.sync(1);
    },
    /** The nearest hit on the segment, in pixels, or null: { body, entity, x, y, nx, ny, fraction }. */
    raycast(x1, y1, x2, y2) {
      let best = null;
      world.rayCast(v(x1, y1), v(x2, y2), (fixture, p, n, fraction) => {
        best = { body: fixture.getBody(), entity: entityOf(fixture.getBody()), x: p.x * ppm, y: p.y * ppm, nx: n.x, ny: n.y, fraction };
        return fraction; // clip the ray: the last callback is the closest
      });
      return best;
    },
    /** Outlines of every fixture (static grey, awake green, asleep blue) for tuning shapes. */
    debugDraw(ctx) {
      const path = (pts, close) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x * ppm, p.y * ppm) : ctx.moveTo(p.x * ppm, p.y * ppm))); if (close) ctx.closePath(); ctx.stroke(); };
      for (let b = world.getBodyList(); b; b = b.getNext()) {
        ctx.strokeStyle = !b.isDynamic() ? "#888" : b.isAwake() ? "#3c3" : "#38f";
        for (let f = b.getFixtureList(); f; f = f.getNext()) {
          const s = f.getShape(), t = s.getType();
          if (t === "circle") { const c = b.getWorldPoint(s.m_p); ctx.beginPath(); ctx.arc(c.x * ppm, c.y * ppm, s.m_radius * ppm, 0, Math.PI * 2); ctx.stroke(); }
          else if (t === "edge") path([b.getWorldPoint(s.m_vertex1), b.getWorldPoint(s.m_vertex2)], false);
          else path(s.m_vertices.map((p) => b.getWorldPoint(p)), t === "polygon" || s.m_isLoop);
        }
      }
    },
  };
  return api;
}
