// Tweens, easings and timers for Kino canvas games (MIT, no dependencies). Everything is driven by
// game time through update(dtMs), so pausing the loop pauses all of it.
const K = (o) => (o && o.kino) || globalThis.kino;
const B1 = 1.70158, B3 = B1 + 1, C4 = (2 * Math.PI) / 3;
const bounce = (t) => {
  const n = 7.5625, d = 2.75;
  if (t < 1 / d) return n * t * t;
  if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
  if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
  return n * (t -= 2.625 / d) * t + 0.984375;
};
export const easings = {
  linear: (t) => t,
  quadIn: (t) => t * t, quadOut: (t) => 1 - (1 - t) * (1 - t),
  quadInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  cubicIn: (t) => t ** 3, cubicOut: (t) => 1 - Math.pow(1 - t, 3),
  cubicInOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - Math.pow(-2 * t + 2, 3) / 2),
  sineIn: (t) => 1 - Math.cos((t * Math.PI) / 2), sineOut: (t) => Math.sin((t * Math.PI) / 2),
  sineInOut: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  expoIn: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, 10 * t - 10)),
  expoOut: (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  backIn: (t) => B3 * t ** 3 - B1 * t * t, backOut: (t) => 1 + B3 * Math.pow(t - 1, 3) + B1 * Math.pow(t - 1, 2),
  elasticOut: (t) => (t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * C4) + 1),
  bounceOut: bounce,
};

const HEX = /^#[0-9a-f]{6}$/i;
const rgb = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const hex = (a) => "#" + a.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a, b, t) => (typeof a === "number" ? a + (b - a) * t : hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t)));

// A runner has update(dt) -> leftover dt (>= 0 once done) and a `done` flag.
function makeTween(target, props, opts, kino) {
  const { duration = 300, ease = "quadOut", delay = 0, repeat = 0, yoyo = false, onUpdate, onComplete } = opts;
  const f = typeof ease === "function" ? ease : easings[ease];
  if (!f) throw new TypeError(`unknown easing ${ease}`);
  for (const k of Object.keys(props)) {
    const cur = target[k], to = props[k];
    const ok = typeof cur === "number" ? typeof to === "number" : typeof cur === "string" && HEX.test(cur) && typeof to === "string" && HEX.test(to);
    if (!ok) throw new TypeError(`cannot tween "${k}"`);
  }
  let resolve; const finished = new Promise((r) => (resolve = r));
  const n = repeat + 1, endT = yoyo && n % 2 === 0 ? 0 : 1;
  let el = 0, from = null;
  const apply = (t) => {
    const e = f(t);
    for (const k in props) target[k] = t === 1 ? props[k] : t === 0 ? from[k] : mix(from[k], props[k], e);
    onUpdate?.(e);
  };
  const tw = {
    finished, done: false, paused: false,
    pause() { tw.paused = true; }, resume() { tw.paused = false; },
    stop() { if (!tw.done) { tw.done = true; resolve(); } },
    update(dt) {
      if (tw.done || tw.paused) return 0;
      if (!from) { from = {}; for (const k in props) from[k] = target[k]; }
      if (kino?.device?.reducedMotion) { apply(endT); tw.done = true; onComplete?.(); resolve(); return 0; }
      el += dt;
      const run = el - delay;
      if (run < 0) return 0;
      if (duration <= 0 || run >= duration * n) {
        apply(endT); tw.done = true; onComplete?.(); resolve();
        return duration <= 0 ? run : run - duration * n;
      }
      const cycle = Math.floor(run / duration), p = (run - cycle * duration) / duration;
      apply(yoyo && cycle % 2 === 1 ? 1 - p : p);
      return 0;
    },
  };
  return tw;
}

export function tweens(o = {}) {
  const kino = K(o), items = [];
  const build = (s) => {
    if (s.wait !== undefined) return makeTween({ w: 0 }, { w: 1 }, { duration: s.wait, ease: "linear" }, null);
    const { target, props, ...opts } = s;
    return makeTween(target, props, opts, kino);
  };
  const add = (t) => { items.push(t); return t; };
  const group = (steps, serial) => {
    const kids = steps.map(build);
    let i = 0, resolve; const finished = new Promise((r) => (resolve = r));
    const g = {
      finished, done: false, paused: false,
      pause() { g.paused = true; }, resume() { g.paused = false; },
      stop() { g.done = true; resolve(); },
      update(dt) {
        if (g.done || g.paused) return 0;
        let left = dt;
        if (serial) {
          while (i < kids.length) { left = kids[i].update(left); if (!kids[i].done) return 0; i++; }
        } else {
          left = Infinity; let all = true;
          for (const k of kids) { if (!k.done) { const l = k.update(dt); if (k.done) left = Math.min(left, l); else all = false; } }
          if (!all) return 0;
          if (left === Infinity) left = 0;
        }
        g.done = true; resolve(); return left;
      },
    };
    return add(g);
  };
  return {
    to: (target, props, opts = {}) => add(makeTween(target, props, opts, kino)),
    sequence: (steps) => group(steps, true),
    parallel: (steps) => group(steps, false),
    update(dt) {
      for (const t of items.slice()) t.update(dt);
      for (let i = items.length - 1; i >= 0; i--) if (items[i].done) items.splice(i, 1);
    },
    clear() { for (const t of items) t.stop(); items.length = 0; },
  };
}

export function timers() {
  const list = [];
  const add = (ms, fn, repeat) => { const t = { left: ms, ms, fn, repeat, dead: false, cancel() { t.dead = true; } }; list.push(t); return t; };
  return {
    after: (ms, fn) => add(ms, fn, false),
    every: (ms, fn) => add(Math.max(1, ms), fn, true),
    update(dt) {
      for (const t of list.slice()) {
        if (t.dead) continue;
        t.left -= dt;
        while (!t.dead && t.left <= 0) { t.fn(); if (t.repeat) t.left += t.ms; else t.dead = true; }
      }
      for (let i = list.length - 1; i >= 0; i--) if (list[i].dead) list.splice(i, 1);
    },
  };
}
