// Achievements for Kino canvas games (MIT, no dependencies): unlock/progress stored in kino.storage (synced by Kino),
// an unlock toast and a ready-made list menu, all on the kit UI.
import { t, drawText, measure } from "./text.mjs";
import { button, menu, widget, boxFill } from "./ui.mjs";
import { drawable } from "./skin.mjs";
import { easings } from "./motion.mjs";

const K = (o) => (o && o.kino) || globalThis.kino;
const HIDDEN = { es: "Logro oculto", en: "Hidden achievement" };
const loc = (v, lang, kino) => (v && typeof v === "object" ? t(v, lang, kino) : v ?? "");

/** defs: { id: { title, description, icon, goal, hidden } } (title/description a string or { es, en }).
 *  Returns { ready, unlock(id), progress(id, n), get(id), all(), onUnlock(cb) }. unlock/progress are async (writes are
 *  serialised, like records()); unlock resolves true only the first time, and rejects (state untouched, retry works)
 *  if the storage write fails. progress's n is the ABSOLUTE value so far (NaN counts as 0), not an increment.
 *  Each write first re-reads storage and merges (union of unlocked, max progress) so two synced devices don't clobber
 *  each other. get/all read memory, so await `ready` first. */
export function achievements(defs, { storageKey = "kit.achievements", kino: k, lang } = {}) {
  const kino = K({ kino: k });
  let state = {}, queue = Promise.resolve(), cbs = [];
  const read = async () => { try { const v = JSON.parse(await kino.storage.get(storageKey)); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  const merge = (a, b) => {
    const out = {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = a[id] || {}, y = b[id] || {}, p = Math.max(Number(x.p) || 0, Number(y.p) || 0), u = x.u || y.u;
      out[id] = u ? { p, u } : { p };
    }
    return out;
  };
  const ready = read().then((v) => { state = merge(state, v); });
  const view = (id, masked) => {
    const d = defs[id], s = state[id] || {}, unlocked = !!s.u, hide = masked && d.hidden && !unlocked;
    return {
      id, unlocked, hidden: !!d.hidden && !unlocked, goal: d.goal ?? 1, progress: unlocked ? Math.max(s.p || 0, d.goal ?? 1) : s.p || 0, icon: hide ? null : d.icon ?? null,
      title: hide ? t(HIDDEN, lang, kino) : loc(d.title, lang, kino), description: hide ? "" : loc(d.description, lang, kino),
    };
  };
  const serial = (fn) => { const run = queue.then(async () => { await ready; return fn(); }); queue = run.catch(() => {}); return run; };
  const apply = async (id, p) => {
    const d = defs[id];
    if (!d) return false;
    const cur = merge(state, await read());
    if (cur[id]?.u) { state = cur; return false; }
    const goal = d.goal ?? 1, now = p === null || p >= goal;
    cur[id] = { p: now ? goal : Math.max(cur[id]?.p || 0, p), ...(now ? { u: Date.now() } : {}) };
    await kino.storage.set(storageKey, JSON.stringify(cur)); // on failure `state` stays as it was
    state = cur;
    if (now) for (const cb of [...cbs]) try { cb(view(id, false)); } catch { /* a bad listener must not break the others */ }
    return now;
  };
  return {
    ready,
    unlock: (id) => serial(() => apply(id, null)),
    progress: (id, n) => serial(() => apply(id, Number.isFinite(Number(n)) ? Number(n) : 0)),
    get: (id) => (defs[id] ? view(id, true) : null),
    all: () => Object.keys(defs).map((id) => view(id, true)),
    onUnlock(cb) { cbs.push(cb); return () => { cbs = cbs.filter((x) => x !== cb); }; },
  };
}

const LOOK = { font: "24px sans-serif", color: "#ffffff", background: "rgba(32,34,44,0.95)", accent: "#4da3ff", focusColor: "#2f7de1", onAccent: "#ffffff", padding: 12 };

/** Toast for unlocks: queues them, one at a time, sliding in from the top (no slide under reducedMotion).
 *  Call update(dtMs) and draw(ctx, vw) from the game loop. o: { duration, slideMs, style, skin, kino, reducedMotion };
 *  `style` is the same object you give menu() ({ font, color, background, accent }), so the look stays in one place. */
export function achievementToast(ach, o = {}) {
  const dur = o.duration ?? 3000, slide = o.slideMs ?? 250, S = { ...LOOK, ...o.style }, skin = o.skin && drawable(o.skin);
  const q = []; let cur = null, age = 0, box = null;
  const reduced = () => o.reducedMotion ?? !!K(o)?.device?.reducedMotion;
  const next = () => { cur = q.shift() ?? null; age = 0; box = null; };
  const api = {
    get current() { return cur; }, get pending() { return q.length; },
    /** 1 = fully off screen above, 0 = fully shown. */
    offset() { if (!cur || reduced() || slide <= 0) return 0; return 1 - easings.cubicOut(Math.min(1, age / slide, Math.max(0, dur - age) / slide)); },
    update(dt) { if (!cur) return; age += dt; if (age >= dur) next(); },
    draw(ctx, vw) {
      if (!cur) return;
      if (!box) { const m1 = measure(S.font, cur.title, { ctx }), m2 = measure(S.font, cur.description, { ctx }); box = { h1: m1.height, w: Math.max(m1.width, m2.width) + 32, h: m1.height + (cur.description ? m2.height : 0) + 24 }; } // measured once per toast
      const { w, h } = box, x = (vw - w) / 2, y = -(h + 8) * api.offset() + 8;
      ctx.save();
      if (skin) skin.draw(ctx, x, y, w, h); else { ctx.fillStyle = S.background; ctx.fillRect(x, y, w, h); ctx.strokeStyle = S.accent; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h); }
      drawText(ctx, S.font, cur.title, x + 16, y + 12, { color: S.accent });
      if (cur.description) drawText(ctx, S.font, cur.description, x + 16, y + 12 + box.h1, { color: S.color });
      ctx.restore();
    },
    destroy: () => off(),
  };
  const off = ach.onUnlock((a) => { q.push(a); if (!cur) next(); });
  return api;
}

/** A menu listing every achievement (one focusable row each, so a long list scrolls) plus a Back button when onBack is given.
 *  menuOpts go to menu() (onBack, style, toLogical, kino...) plus `format(a) -> string` for the row text. A row draws the
 *  achievement's `icon` (an image) when it has one. Rows refresh on each unlock and once storage has loaded.
 *  The menu subscribes to `ach`: call menu.dispose() when you discard it, or it keeps updating. */
export function achievementsMenu(ach, menuOpts = {}) {
  const m = menu({ layout: "column", ...menuOpts }), rows = new Map(), look = { ...LOOK, ...menuOpts.style };
  const format = menuOpts.format || ((a) => `${a.unlocked ? "[x]" : "[ ]"} ${a.title}${a.description ? " - " + a.description : ""}${!a.unlocked && a.goal > 1 && !a.hidden ? ` (${a.progress}/${a.goal})` : ""}`);
  const row = () => widget({
    focusable: true, text: "", icon: null, onPress() {},
    measure(ctx, w, S = look) { const mm = measure(S.font, w.text, { ctx }), p = S.padding ?? look.padding; return { w: mm.width + (w.icon ? mm.height + 8 : 0) + 2 * p, h: mm.height + 2 * p }; },
    draw(ctx, w, st) {
      const S = st.style, p = S.padding ?? look.padding, name = w.disabled ? "disabled" : st.pressed ? "pressed" : st.focused ? "focused" : "normal";
      // same box painter as the built-in widgets: skin, gradient, radius, border, shadow; the focus colour fills a plain box
      boxFill(ctx, w, S, st.focused && !S.skin && !S.gradient ? S.focusColor ?? S.accent : S.background, name);
      const th = w.h - 2 * p, im = w.icon, ok = im && im.width > 0 && im.complete !== false;
      let tx = w.x + p;
      if (ok) { const k = Math.min(th / im.width, th / im.height); ctx.drawImage(im, tx, w.y + p + (th - im.height * k) / 2, im.width * k, im.height * k); tx += th + 8; } else if (im) tx += th + 8;
      drawText(ctx, S.font, w.text, tx, w.y + p, { color: st.focused ? S.onFocus ?? S.onAccent : S.color });
    },
  });
  const sync = () => { for (const a of ach.all()) { const r = rows.get(a.id) ?? m.add(row()); rows.set(a.id, r); r.text = format(a); r.icon = a.icon; } };
  sync();
  if (menuOpts.onBack) m.add(button(t({ es: "Volver", en: "Back" }, undefined, K(menuOpts)), () => menuOpts.onBack()));
  const off = ach.onUnlock(sync);
  let dead = false;
  ach.ready.then(() => { if (!dead) sync(); });
  m.dispose = () => { dead = true; off(); };
  return m;
}
