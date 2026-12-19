// Camera effects and a particle emitter for Kino canvas games (MIT, no dependencies). Driven by update(dtMs).
import { easings } from "./motion.mjs";
const K = (o) => (o && o.kino) || globalThis.kino;
const pick = (v, r) => (Array.isArray(v) ? v[0] + (v[1] - v[0]) * r() : v);

/** Effects over an engine `camera({x,y})` (the viewport's top-left). follow() centres the target (its centre when it has
 * w/h) on the view, with the deadzone measured around the screen centre. apply(ctx) adds only shake and zoom, between the
 * caller's save()/restore(); scrolling by the camera stays the caller's job (world.draw, parallax.draw). */
export function cameraFx(camera, o = {}) {
  const kino = K(o), rnd = o.random || Math.random;
  // Logical view size (fitScreen's viewW/viewH), never canvas device pixels.
  if (typeof o.size !== "function" && !(o.width > 0 && o.height > 0)) throw new Error("cameraFx: pass width/height or a size() callback with the logical view size");
  const sz = () => { if (o.size) { const v = o.size(); return [v.w ?? v.viewW, v.h ?? v.viewH]; } return [o.width, o.height]; };
  let shk = null, fl = null, fol = null, zm = null;
  const fx = {
    zoom: 1, offsetX: 0, offsetY: 0,
    shake(intensity, ms) { if (!kino?.device?.reducedMotion) shk = { i: intensity, ms, left: ms }; },
    flash(color, ms) { if (!kino?.device?.reducedMotion) fl = { color, ms, left: ms }; },
    follow(target, { lerp = 0.1, deadzone } = {}) {
      const dz = typeof deadzone === "number" ? { w: deadzone, h: deadzone } : deadzone || { w: 0, h: 0 };
      fol = target ? { target, lerp, dz } : null;
    },
    zoomTo(z, ms, ease = "quadOut") {
      if (kino?.device?.reducedMotion || ms <= 0) { fx.zoom = z; zm = null; return; }
      zm = { from: fx.zoom, to: z, ms, t: 0, f: typeof ease === "function" ? ease : easings[ease] };
    },
    update(dt) {
      if (shk) {
        shk.left -= dt;
        if (shk.left <= 0) { shk = null; fx.offsetX = fx.offsetY = 0; }
        else { const k = (shk.i * shk.left) / shk.ms; fx.offsetX = (rnd() * 2 - 1) * k; fx.offsetY = (rnd() * 2 - 1) * k; }
      }
      if (fl && (fl.left -= dt) <= 0) fl = null;
      if (zm) { zm.t += dt; const p = Math.min(1, zm.t / zm.ms); fx.zoom = p >= 1 ? zm.to : zm.from + (zm.to - zm.from) * zm.f(p); if (p >= 1) zm = null; }
      if (fol) {
        const k = 1 - Math.pow(1 - fol.lerp, dt / (1000 / 60)); // frame-rate independent
        const [W, H] = sz(), t = fol.target;
        const goal = { x: t.x + (t.w || 0) / 2 - W / 2, y: t.y + (t.h || 0) / 2 - H / 2 };
        for (const [a, d] of [["x", fol.dz.w / 2], ["y", fol.dz.h / 2]]) {
          const delta = goal[a] - camera[a], over = Math.abs(delta) - d;
          if (over > 0) camera[a] += Math.sign(delta) * over * k;
        }
      }
    },
    apply(ctx) {
      ctx.translate(fx.offsetX, fx.offsetY);
      if (fx.zoom !== 1) { const [W, H] = sz(); ctx.translate(W / 2, H / 2); ctx.scale(fx.zoom, fx.zoom); ctx.translate(-W / 2, -H / 2); }
    },
    drawOverlay(ctx) {
      if (!fl) return;
      const [W, H] = sz();
      ctx.save(); ctx.globalAlpha = fl.left / fl.ms; ctx.fillStyle = fl.color; ctx.fillRect(0, 0, W, H); ctx.restore();
    },
  };
  return fx;
}

/** Fixed-size particle pool (typed arrays; no per-frame allocation). Speeds are px/s, life/dt in ms. */
export function particles({ max = 500, kino: k, random: rnd = Math.random } = {}) {
  const kino = k || globalThis.kino;
  const X = new Float32Array(max), Y = new Float32Array(max), VX = new Float32Array(max), VY = new Float32Array(max);
  const AGE = new Float32Array(max), LIFE = new Float32Array(max), SZ = new Float32Array(max), G = new Float32Array(max);
  const FADE = new Uint8Array(max), CIRC = new Uint8Array(max), ON = new Uint8Array(max), COL = new Array(max).fill("#fff");
  const streams = [];
  let cursor = 0;
  const emit = (x, y, op) => {
    const { speed = 100, spread = Math.PI * 2, angle = 0, life = 600, gravity = 0, size = 3, color = "#fff", colors, fade = true, shape = "square" } = op;
    for (let n = 0; n < max; n++) {
      const i = (cursor + n) % max;
      if (ON[i]) continue;
      cursor = (i + 1) % max;
      const a = angle + (rnd() - 0.5) * spread, s = pick(speed, rnd);
      X[i] = x; Y[i] = y; VX[i] = Math.cos(a) * s; VY[i] = Math.sin(a) * s; AGE[i] = 0; LIFE[i] = pick(life, rnd);
      SZ[i] = pick(size, rnd); G[i] = gravity; FADE[i] = fade ? 1 : 0; CIRC[i] = shape === "circle" ? 1 : 0; ON[i] = 1;
      COL[i] = colors ? colors[Math.floor(rnd() * colors.length) % colors.length] : color;
      return;
    }
  };
  const p = {
    get alive() { let c = 0; for (let i = 0; i < max; i++) c += ON[i]; return c; },
    burst(x, y, op = {}) {
      const n = kino?.device?.reducedMotion ? Math.ceil((op.count ?? 10) / 2) : op.count ?? 10; // fewer under reduced motion
      for (let i = 0; i < n; i++) emit(x, y, op);
    },
    stream(x, y, op = {}) {
      const s = { x, y, op, acc: 0, stop() { s.dead = true; } };
      streams.push(s); return s;
    },
    update(dt) {
      for (const s of streams) { s.acc += ((s.op.rate ?? 30) * dt) / 1000; while (s.acc >= 1) { s.acc--; emit(s.x, s.y, s.op); } }
      for (let i = streams.length - 1; i >= 0; i--) if (streams[i].dead) streams.splice(i, 1);
      const sec = dt / 1000;
      for (let i = 0; i < max; i++) {
        if (!ON[i]) continue;
        if ((AGE[i] += dt) >= LIFE[i]) { ON[i] = 0; continue; }
        VY[i] += G[i] * sec; X[i] += VX[i] * sec; Y[i] += VY[i] * sec;
      }
    },
    draw(ctx) {
      for (let i = 0; i < max; i++) {
        if (!ON[i]) continue;
        ctx.globalAlpha = FADE[i] ? 1 - AGE[i] / LIFE[i] : 1; ctx.fillStyle = COL[i];
        if (CIRC[i]) { ctx.beginPath(); ctx.arc(X[i], Y[i], SZ[i] / 2, 0, Math.PI * 2); ctx.fill(); }
        else ctx.fillRect(X[i] - SZ[i] / 2, Y[i] - SZ[i] / 2, SZ[i], SZ[i]);
      }
      ctx.globalAlpha = 1;
    },
  };
  return p;
}
