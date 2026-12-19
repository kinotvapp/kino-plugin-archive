// Motion controls over kino.motion for Kino canvas games (MIT, no dependencies): device tilt as a joystick, and shake.
// Kino reads the sensors natively, corrected for the screen's rotation, and stops them while the game is paused.
const K = (o) => (o && o.kino) || globalThis.kino;

// Every helper on one page shares the sensors: kino.motion.start replaces the kinds, so each change asks for all the kinds
// still in use (counted per helper), and the last helper to go stops them.
const wanted = new WeakMap();
function want(kino, kind, d) {
  const m = wanted.get(kino) || new Map();
  wanted.set(kino, m);
  const n = (m.get(kind) || 0) + d;
  if (n > 0) m.set(kind, n); else m.delete(kind);
  const kinds = [...m.keys()];
  return Promise.resolve(kinds.length ? kino.motion.start({ rate: "game", kinds }) : kino.motion.stop?.()).catch(() => []);
}

/**
 * Device tilt as a stick: dx (-1 left .. 1 right) from roll, dy (-1 up .. 1 down) from pitch, both in degrees from the
 * calibrated pose. o: { deadzone = 3, maxAngle = 30, input } — with `input` (from input()) it merges into joystick().
 * calibrate() makes the current pose level; dispose() stops listening.
 */
export function tilt(o = {}) {
  const kino = K(o), { deadzone = 3, maxAngle = 30 } = o;
  let last = null, zero = { pitch: 0, roll: 0 }, pendingZero = false;
  const axis = (deg) => {
    const a = Math.abs(deg);
    if (a <= deadzone) return 0;
    return Math.sign(deg) * Math.min(1, (a - deadzone) / Math.max(1e-6, maxAngle - deadzone));
  };
  const t = {
    dx: 0, dy: 0,
    get active() { return t.dx !== 0 || t.dy !== 0; },
    calibrate() {
      if (last) zero = { pitch: last.pitch, roll: last.roll }; else pendingZero = true;
      t.dx = 0; t.dy = 0;
    },
  };
  const off = kino.motion.on((e) => {
    if (!e.tilt) return;
    last = e.tilt;
    if (pendingZero) { pendingZero = false; zero = { pitch: last.pitch, roll: last.roll }; }
    t.dx = axis(last.roll - zero.roll);
    // Top edge down (positive pitch) rolls things up the screen.
    t.dy = axis(zero.pitch - last.pitch);
  });
  let live = true;
  // A disposed tilt rests: the stick it fed goes back to the centre and leaves input().
  t.dispose = () => {
    if (!live) return;
    live = false;
    off();
    t.dx = 0; t.dy = 0;
    o.input?.detach?.(t);
    want(kino, "tilt", -1);
  };
  want(kino, "tilt", 1);
  o.input?.attach?.(t);
  return t;
}

/**
 * Calls cb() when the device is shaken: acceleration beyond gravity over `threshold` m/s², at most once per `cooldownMs`.
 * o: { threshold = 15, cooldownMs = 1000 }. Returns a function that stops it.
 */
export function shake(o = {}, cb) {
  const kino = K(o), { threshold = 15, cooldownMs = 1000 } = o;
  let lastAt = -Infinity;
  const off = kino.motion.on((e) => {
    const a = e.accel;
    if (!a) return;
    // Kino's accel includes gravity: what passes it is the shake.
    if (Math.abs(Math.hypot(a.x, a.y, a.z) - 9.81) <= threshold || e.t - lastAt < cooldownMs) return;
    lastAt = e.t;
    cb();
  });
  want(kino, "accel", 1);
  let live = true;
  return () => { if (!live) return; live = false; off(); want(kino, "accel", -1); };
}
