// Menus and in-game UI for Kino canvas games (MIT, no dependencies): widgets, stack/grid layout with anchors, spatial
// D-pad focus (with wrap), touch/mouse hit-testing and a focus ring. Everything works in the game's logical units;
// pointer events carry CSS px, so give the menu `toLogical(x, y) -> { x, y }` or `fit` (the fitScreen() result).
import { drawText, measure } from "./text.mjs";
import { drawable, skin as makeSkin } from "./skin.mjs";

const K = (o) => (o && o.kino) || globalThis.kino;
const FOCUS_MS = 120;
const DEFAULTS = {
  font: "28px sans-serif", color: "#ffffff", background: "rgba(32,34,44,0.92)", accent: "#4da3ff", focusColor: "#2f7de1", focusScale: 1.06, disabledAlpha: 0.4,
  onAccent: "#ffffff", outline: "rgba(255,255,255,0.3)", focusWidth: 3, padding: 12, gap: 12, minWidth: 0,
};

// x/y/w/h given in `props` are kept as `abs` for layout: "absolute"; the menu's layout overwrites x/y/w/h otherwise.
const mk = (type, interactive, props) => ({ type, interactive, disabled: false, visible: true, style: {}, x: 0, y: 0, w: 0, h: 0, nw: 0, nh: 0, scale: 1, f: 0, abs: ["x", "y", "w", "h"].some((k) => k in props) ? { x: props.x ?? 0, y: props.y ?? 0, w: props.w, h: props.h } : null, ...props });
/** A new widget type: { focusable, measure(ctx, w) -> { w, h }, draw(ctx, w, state), handle(e) -> bool, onPress(p) }.
 *  It takes part in focus, layout and hit-testing like the built-in ones. */
export const widget = (spec = {}) => mk("custom", !!spec.focusable, spec);

/** Each widget: { disabled, visible, style } plus its own fields; x/y/w/h are set by the menu's layout. */
export const button = (text, onPress, o = {}) => mk("button", true, { text, onPress, ...o });
export const toggle = (text, value, onChange, o = {}) => mk("toggle", true, { text, value: !!value, onChange, ...o });
export const slider = (text, { min = 0, max = 1, step = 0.1, value = min } = {}, onChange, o = {}) => mk("slider", true, { text, min, max, step, value, onChange, ...o });
export const choice = (text, options, index = 0, onChange, o = {}) => mk("choice", true, { text, options, index, onChange, ...o });
/** Text typed through Kino's own keyboard (TV remote, phone or physical): OK or a tap opens kino.app.prompt; `value` holds the text.
 *  kind: 'text' | 'number' | 'code'; maxLength 1..200; hint shows while empty. onChange(value) after the person confirms. */
export const textField = (text, { kind = "text", maxLength = 200, value = "", hint = "" } = {}, onChange, o = {}) =>
  mk("textField", true, { text, kind, maxLength, value: String(value), hint, onChange, ...o });
export const label = (text, o = {}) => mk("label", false, { text, ...o });
export const image = (img, o = {}) => mk("image", false, { img, ...o });
export const bar = ({ value = 0, max = 1 } = {}, o = {}) => mk("bar", false, { value, max, ...o });
export const counter = ({ icon, value = 0 } = {}, o = {}) => mk("counter", false, { icon, value, ...o });
/** Container: `children` laid out by o.layout ('column' default | 'row' | 'grid' + columns), o.gap, with an optional o.title. */
export const panel = (children, o = {}) => mk("panel", false, { children, title: o.title, cfg: { layout: o.layout || "column", columns: o.columns, gap: o.gap ?? 8 }, ...o });
/** Modal: show with menu.open(d); traps focus until a button pressed or `b`. buttons: [{ label, onPress }]. */
export function dialog(text, buttons = [], o = {}) {
  const row = panel(buttons.map((b) => button(b.label, () => { b.onPress?.(); d.close?.(); })), { layout: "row", gap: 12, style: { background: null, padding: 0 } });
  const d = panel([label(text, { style: { maxWidth: 560 } }), row], { gap: 20, ...o });
  d.modal = true;
  return d;
}

// state: { focused, pressed, disabled } - the matching sub-styles (from the menu base and the widget) merge over the base, in that order.
// Order: menu base, widget base, then per active state menu's then widget's (the widget is more specific).
const STATES = ["focused", "pressed", "disabled"];
const skins = new WeakMap(); // bare nineSlice/image/frame/AnimPlayer -> one shared skin({ normal })
const asSkin = (x) => (!x || x.pick ? x : skins.get(x) || (skins.set(x, makeSkin({ normal: x })), skins.get(x)));
const styleOf = (w, B, st) => {
  const S = { ...DEFAULTS, ...B, ...w.style };
  if (st) for (const k of STATES) if (st[k]) Object.assign(S, B[k], w.style[k]);
  if (S.skin) S.skin = asSkin(S.skin);
  return S;
};
// Every skin a widget could show (any state, widget or menu level), so animated ones advance whichever state is on screen.
const skinsOf = (w, B) => [B, w.style, ...STATES.flatMap((k) => [B[k], w.style[k]])].map((x) => asSkin(x?.skin)).filter(Boolean);
const overrides = (w, B, st, key) => ["focused", "pressed"].some((k) => st[k] && (w.style[k]?.[key] !== undefined || B[k]?.[key] !== undefined));
const lineH = (S) => measure(S.font, "x", { ctx: S.ctx }).height;
const txtW = (S, s) => measure(S.font, S.uppercase ? String(s).toUpperCase() : s, { ctx: S.ctx }).width; // S.ctx = the draw() context once there is one

// Natural size of a widget (and, for panels, of everything inside it).
function size(w, B) {
  const S = styleOf(w, B), p = S.padding, lh = lineH(S);
  let nw = 0, nh = 0;
  const cm = w.measure?.(S.ctx, w, S);
  if (cm) { nw = cm.w; nh = cm.h; }
  else if (w.type === "button") { nw = txtW(S, w.text) + 2 * p; nh = lh + 2 * p; }
  else if (w.type === "toggle") { nw = txtW(S, w.text) + 2 * p + 24 + 56; nh = lh + 2 * p; }
  else if (w.type === "choice") { nw = txtW(S, w.text) + Math.max(0, ...w.options.map((s) => txtW(S, "< " + s + " >"))) + 3 * p + 24; nh = lh + 2 * p; }
  else if (w.type === "textField") { nw = txtW(S, w.text) + Math.max(160, txtW(S, w.value || w.hint)) + 3 * p; nh = lh + 2 * p; }
  else if (w.type === "slider") { nw = Math.max(txtW(S, w.text) + txtW(S, String(w.max)) + 3 * p + 24, 240); nh = lh + 2 * p + 20; }
  else if (w.type === "label") { const m = measure(S.font, S.uppercase ? String(w.text).toUpperCase() : w.text, { maxWidth: S.maxWidth, ctx: S.ctx }); nw = m.width; nh = m.height; }
  else if (w.type === "image") { nw = S.width ?? w.img.width; nh = S.height ?? w.img.height; }
  else if (w.type === "bar") { nw = S.width ?? 240; nh = S.height ?? 20; }
  else if (w.type === "counter") { const is = S.iconSize ?? lh; nw = (w.icon ? is + 8 : 0) + txtW(S, String(w.value)); nh = Math.max(lh, w.icon ? is : 0); }
  else if (w.type === "panel") {
    for (const c of w.children) if (c.visible) size(c, B);
    const c = arrange(w.children, w.cfg, 0, 0, 0, B), th = w.title ? lh + p : 0;
    nw = Math.max(c.w, w.title ? txtW(S, w.title) : 0) + 2 * p; nh = c.h + th + 2 * p;
  }
  w.nw = Math.max(S.width ?? nw, S.minWidth); w.nh = S.height ?? nh;
  w.w = w.nw; w.h = w.nh;
}

const STRETCH = new Set(["button", "toggle", "choice", "slider", "textField", "label", "bar", "panel"]);

// Positions `items` from (ox, oy); returns the content size. Items are stretched to the common cell size (or minW).
function arrange(items, cfg, ox, oy, minW, B, maxW = Infinity) {
  const list = items.filter((i) => i.visible), gap = cfg.gap ?? B.gap ?? DEFAULTS.gap;
  if (!list.length) return { w: 0, h: 0 };
  const cols = cfg.layout === "grid" ? Math.max(1, cfg.columns || 2) : cfg.layout === "row" ? list.length : 1;
  const rows = Math.ceil(list.length / cols);
  const cw = Math.max(minW, ...list.map((i) => i.nw)), ch = Math.max(...list.map((i) => i.nh));
  const colW = new Array(cols).fill(0), rowH = new Array(rows).fill(0);
  const uniformW = cfg.layout !== "row", uniformH = cfg.layout !== "column";
  list.forEach((it, i) => {
    const c = i % cols, r = (i / cols) | 0;
    colW[c] = Math.max(colW[c], uniformW ? cw : it.nw); rowH[r] = Math.max(rowH[r], uniformH ? ch : it.nh);
  });
  if (cols === 1 && colW[0] > maxW) colW[0] = maxW; // a single column never runs wider than the view
  const colX = [], rowY = [];
  colW.reduce((x, w, i) => (colX[i] = x, x + w + gap), 0);
  rowH.reduce((y, h, i) => (rowY[i] = y, y + h + gap), 0);
  list.forEach((it, i) => {
    const c = i % cols, r = (i / cols) | 0, stretch = STRETCH.has(it.type);
    it.w = stretch ? colW[c] : Math.min(it.nw, colW[c]); it.h = it.interactive || it.type === "panel" ? rowH[r] : it.nh;
    it.x = ox + colX[c] + (colW[c] - it.w) / 2; it.y = oy + rowY[r] + (rowH[r] - it.h) / 2;
    if (it.type === "panel") placeChildren(it, B);
  });
  return { w: colW.reduce((a, b) => a + b, 0) + gap * (cols - 1), h: rowH.reduce((a, b) => a + b, 0) + gap * (rows - 1) };
}

function placeChildren(p, B) {
  const S = styleOf(p, B), pad = S.padding, th = p.title ? lineH(S) + pad : 0;
  arrange(p.children, p.cfg, p.x + pad, p.y + pad + th, p.w - 2 * pad, B);
}

const flat = (items, out = [], all = false) => {
  for (const w of items) {
    if (!w.visible) continue;
    if (w.interactive) { if (all || !w.disabled) out.push(w); } else if (w.children) flat(w.children, out, all);
  }
  return out;
};
const everything = (items, out = []) => { for (const w of items) { out.push(w); if (w.children) everything(w.children, out); } return out; };
const hit = (w, p) => p.x >= w.x && p.x <= w.x + w.w && p.y >= w.y && p.y <= w.y + w.h;

// Spatial focus: nearest centre in the pressed direction's dominant-axis cone (ties: smaller perpendicular offset),
// else any widget on that side by weighted distance, else wrap to the far end of the same row/column.
function neighbour(cur, cands, dir) {
  const vert = dir === "up" || dir === "down", sign = dir === "right" || dir === "down" ? 1 : -1;
  const cx = cur.x + cur.w / 2, cy = cur.y + cur.h / 2;
  const rel = cands.filter((c) => c !== cur).map((c) => {
    const dx = c.x + c.w / 2 - cx, dy = c.y + c.h / 2 - cy;
    return { c, along: (vert ? dy : dx) * sign, perp: Math.abs(vert ? dx : dy) };
  });
  const pick = (list, score) => list.reduce((b, e) => { const s = score(e); return !b || s[0] < b.s[0] - 1e-6 || (Math.abs(s[0] - b.s[0]) <= 1e-6 && s[1] < b.s[1]) ? { e, s } : b; }, null)?.e.c;
  return pick(rel.filter((e) => e.along > 0 && e.along >= e.perp), (e) => [Math.hypot(e.along, e.perp), e.perp])
    || pick(rel.filter((e) => e.along > 0), (e) => [e.along + 2 * e.perp, e.perp])
    || pick(rel.filter((e) => e.perp < (vert ? cur.w : cur.h) / 2), (e) => [e.along, e.perp]); // wrap: most negative along = far end
}

const sliderSet = (w, v, snap) => {
  const dec = Math.max(...[w.step, w.min].map((n) => (String(n).split(".")[1] || "").length));
  const q = Number(Math.min(w.max, Math.max(w.min, snap ? w.min + Math.round((v - w.min) / w.step) * w.step : v)).toFixed(dec));
  if (q !== w.value) { w.value = q; w.onChange?.(q); }
};
const sliderX = (w, B, x) => { const p = styleOf(w, B).padding; sliderSet(w, w.min + ((x - w.x - p) / Math.max(1, w.w - 2 * p)) * (w.max - w.min), true); };
const choiceStep = (w, d) => { if (!w.options.length) return; w.index = (w.index + d + w.options.length) % w.options.length; w.onChange?.(w.index, w.options[w.index]); };

/** Container with focus handling. o: { layout, columns, gap, anchor, padding, style, onBack, toLogical, fit, reducedMotion, kino }.
 *  anchor: 'center' | 'top' | 'bottom' | 'left' | 'right' | 'topleft' | 'bottomright' … (words combine). */
export function menu(o = {}) {
  const cfg = { layout: o.layout || "column", columns: o.columns, gap: o.gap ?? 12 };
  const anchor = String(o.anchor || (o.layout === "absolute" ? "topleft" : "center")).toLowerCase(), pad = o.padding ?? 24;
  let vhNow = 0, focus = null, drag = null, press = null, ctxNow = null, held = null, seen = null, maxScroll = 0, tx = null, ty = null, curT = 0;
  const abs = cfg.layout === "absolute", cur = o.cursor && drawable(o.cursor.sprite || o.cursor.image);
  const snd = (n) => { if (o.sounds?.[n] != null) o.audio?.play(o.sounds[n]); };
  const reduced = () => o.reducedMotion ?? !!K(o)?.device?.reducedMotion;
  const m = {
    items: [], modals: [], scroll: 0, style: o.style || {}, onBack: o.onBack, toLogical: o.toLogical, fit: o.fit,
    add(w) { m.items.push(w); return w; },
    get modal() { return m.modals.at(-1) ?? null; },
    get focused() { ensure(); return focus; },
    focus(w) { if (scope().includes(w)) focus = w; },
    open(d) { d._prev = focus; m.modals.push(d); d.close = () => { m.modals = m.modals.filter((x) => x !== d); focus = d._prev; d.onClose?.(); }; focus = null; return d; },
    cursor: { x: 0, y: 0, fx: 0, fy: 0 },
    handle, update, draw,
  };
  const scope = () => flat(m.modal ? [m.modal] : m.items);
  const ensure = () => { const l = scope(); if (!l.includes(focus)) focus = l[0] ?? null; };
  const base = () => ({ ...m.style, gap: cfg.gap, ctx: ctxNow || undefined });
  const toL = (e) => m.toLogical ? m.toLogical(e.x, e.y) : m.fit ? { x: (e.x * (K(o)?.device?.dpr || 1) - m.fit.offsetX) / m.fit.scale, y: (e.y * (K(o)?.device?.dpr || 1) - m.fit.offsetY) / m.fit.scale } : { x: e.x, y: e.y };

  function activate(w, p) {
    snd("select");
    if (w.type === "custom") w.onPress?.(p);
    else if (w.type === "button") w.onPress?.();
    else if (w.type === "toggle") { w.value = !w.value; w.onChange?.(w.value); }
    else if (w.type === "choice") choiceStep(w, 1);
    else if (w.type === "slider" && p) sliderX(w, base(), p.x);
    else if (w.type === "textField") prompt(w);
  }

  // One prompt at a time; the game is paused by Kino while it shows. null (cancel) keeps the value.
  function prompt(w) {
    const kino = K(o);
    if (w.asking || !kino?.app?.prompt) return;
    w.asking = true;
    const done = (v) => { w.asking = false; if (typeof v === "string" && v !== w.value) { w.value = v; w.onChange?.(v); } };
    let asked;
    // A prompt that throws at once frees the field right away.
    try { asked = kino.app.prompt({ title: w.text, hint: w.hint, initial: w.value.slice(0, w.maxLength), maxLength: w.maxLength, kind: w.kind }); } catch (e) { done(null); return; }
    Promise.resolve(asked).then(done, () => done(null));
  }

  function handle(e) {
    ensure();
    if (e.type === "down" || e.type === "cancel") { press = null; held = null; } // a stray release must not activate after a new press
    const before = focus, r = route(e);
    if (focus !== before && focus) snd("move");
    return r;
  }

  function route(e) {
    if (e.type === "down") {
      const k = e.key;
      if (focus?.handle?.(e)) return true;
      if (k === "up" || k === "down" || k === "left" || k === "right") {
        const f = focus;
        if (f && (k === "left" || k === "right") && (f.type === "slider" || f.type === "choice")) {
          const d = k === "right" ? 1 : -1;
          if (f.type === "choice") choiceStep(f, d); else sliderSet(f, f.value + d * f.step);
          return true;
        }
        const n = f && neighbour(f, scope(), k);
        if (n) focus = n;
        return !!f;
      }
      if (k === "ok" || k === "a") { if (focus) activate(focus); return !!focus; }
      if (k === "b") {
        if (m.modal) { snd("back"); m.modal.close(); return true; }
        if (m.onBack) { snd("back"); m.onBack(); return true; }
      }
      return false;
    }
    if (e.type === "tap" || e.type === "hold" || e.type === "move" || e.type === "release") {
      const p = toL(e), w = flat(m.modal ? [m.modal] : m.items, [], true).find((x) => hit(x, p));
      if (w?.disabled && e.type !== "release") { const act = e.type === "tap" || e.type === "hold"; if (act) snd("error"); return act; }
      // a custom widget gets pointer events in logical coordinates; while it holds the press it also gets the moves
      const ev = { ...e, x: p.x, y: p.y };
      if (e.type === "release" && held) { const h = held; held = null; if (h.handle?.(ev)) { press = null; return true; } }
      if (e.type === "move" && held) { held.handle?.({ ...ev, pressed: true }); return true; }
      if (w?.type === "custom" && w.handle && e.type !== "release" && w.handle(ev)) { if (e.type !== "move") focus = w; if (e.type === "hold") { held = w; press = w; } return true; }
      if (w?.type === "custom" && e.type === "hold" && w.handle) held = w;
      if (e.type === "release") {
        // a press that ends on the widget it started on activates it (a slow press arrives as hold + release, no tap)
        const was = !!drag, started = press; drag = null; press = null;
        if (started && w === started) { focus = w; activate(w, p); return true; }
        return was || !!started;
      }
      if (e.type === "move") {
        if (!e.pressed) drag = null;
        if (drag && e.pressed) { sliderX(drag, base(), p.x); return true; }
        if (!w) return false;
        if (e.pressed && w.type === "slider") drag = w;
        if (e.source === "mouse") focus = w;
        return true;
      }
      if (!w) return !!m.modal; // a modal swallows taps outside it
      focus = w;
      if (e.type === "hold") { if (w.type === "slider") { drag = w; sliderX(w, base(), p.x); } else press = w; return true; }
      activate(w, p);
      return true;
    }
    if (e.type === "wheel" && focus?.type === "custom" && focus.handle?.(e)) return true;
    if (e.type === "wheel" || (e.type === "swipe" && (e.dir === "up" || e.dir === "down"))) {
      if (m.modal || maxScroll <= 0) return false;
      m.scroll += e.type === "wheel" ? e.dy : (e.dir === "up" ? 1 : -1) * vhNow * 0.5; // swipe up drags content up
      return true;
    }
    return false;
  }

  function update(dt) {
    ensure();
    const rm = reduced(), B = base();
    for (const w of everything([...m.items, ...m.modals])) {
      const target = w === focus ? 1 : 0;
      w.f = rm ? target : target > w.f ? Math.min(1, w.f + dt / FOCUS_MS) : Math.max(0, w.f - dt / FOCUS_MS);
      w.scale = rm ? 1 : 1 + (styleOf(w, B, { focused: w === focus }).focusScale - 1) * w.f;
    }
    const seenSkin = new Set();
    for (const w of everything([...m.items, ...m.modals])) for (const k of skinsOf(w, B)) if (!seenSkin.has(k)) { seenSkin.add(k); k.update?.(dt); }
    cur?.update?.(dt);
    if (tx !== null) {
      const c = m.cursor, ms = o.cursor.slideMs ?? 120;
      curT += dt;
      const k = rm || ms <= 0 ? 1 : Math.min(1, curT / ms);
      c.x = c.fx + (tx - c.fx) * k; c.y = c.fy + (ty - c.fy) * k;
    }
  }

  // Where the cursor sprite wants to be for the focused widget; a change restarts the slide (or jumps when reduced).
  function aim() {
    if (!cur || !focus) return;
    const k = o.cursor, c = m.cursor, al = k.align || "left";
    const nx = (al === "right" ? focus.x + focus.w : al === "over" ? focus.x + (focus.w - cur.w) / 2 : focus.x - cur.w) + (k.offsetX || 0);
    const ny = focus.y + (focus.h - cur.h) / 2 + (k.offsetY || 0);
    if (nx === tx && ny === ty) return;
    const first = tx === null;
    tx = nx; ty = ny; curT = 0; c.fx = c.x; c.fy = c.y;
    if (first || reduced() || !(k.slideMs ?? 120)) { c.x = c.fx = nx; c.y = c.fy = ny; }
  }

  function layout(vw, vh) {
    const B = base(), vis = m.items.filter((i) => i.visible), availW = vw - 2 * pad, availH = vh - 2 * pad;
    vhNow = vh;
    vis.forEach((i) => size(i, B));
    if (abs) { absolute(vis, vw, vh, B); maxScroll = 0; ensure(); seen = focus; place_modals(vw, vh, B); return; }
    // A row or grid wider than the view re-flows into fewer columns (a row wraps into a grid).
    let eff = cfg, cols = cfg.layout === "row" ? vis.length : cfg.layout === "grid" ? Math.max(1, cfg.columns || 2) : 1;
    let c = arrange(m.items, eff, 0, 0, 0, B, availW);
    while (cfg.layout !== "column" && c.w > availW && cols > 1) { eff = { ...cfg, layout: "grid", columns: --cols }; c = arrange(m.items, eff, 0, 0, 0, B, availW); }
    // Taller than the view: scroll, following focus when it moves.
    maxScroll = Math.max(0, c.h - availH);
    const place = () => {
      const ox = anchor.includes("left") ? pad : anchor.includes("right") ? vw - pad - c.w : (vw - c.w) / 2;
      const oy = maxScroll > 0 ? pad - m.scroll : anchor.includes("top") ? pad : anchor.includes("bottom") ? vh - pad - c.h : (vh - c.h) / 2;
      arrange(m.items, eff, Math.max(0, ox), oy, 0, B, availW);
    };
    m.scroll = Math.min(maxScroll, Math.max(0, m.scroll));
    place();
    ensure();
    if (focus !== seen) {
      seen = focus;
      if (maxScroll > 0 && focus && !m.modal) {
        if (focus.y < pad) m.scroll -= pad - focus.y; else if (focus.y + focus.h > vh - pad) m.scroll += focus.y + focus.h - (vh - pad);
        m.scroll = Math.min(maxScroll, Math.max(0, m.scroll));
        place();
      }
    }
    place_modals(vw, vh, B);
  }

  function place_modals(vw, vh, B) {
    for (const d of m.modals) {
      size(d, B);
      d.x = (vw - d.nw) / 2; d.y = (vh - d.nh) / 2; d.w = d.nw; d.h = d.nh;
      placeChildren(d, B);
    }
  }

  // layout: 'absolute' - widgets keep their own { x, y, w, h }; the anchor places the bounding box (default top-left, no padding).
  function absolute(vis, vw, vh, B) {
    const box = vis.map((i) => ({ i, x: i.abs?.x ?? 0, y: i.abs?.y ?? 0, w: i.abs?.w ?? i.nw, h: i.abs?.h ?? i.nh }));
    const bw = Math.max(0, ...box.map((b) => b.x + b.w)), bh = Math.max(0, ...box.map((b) => b.y + b.h));
    const ox = anchor.includes("right") ? vw - bw : anchor.includes("left") ? 0 : anchor === "center" || anchor === "top" || anchor === "bottom" ? (vw - bw) / 2 : 0;
    const oy = anchor.includes("bottom") ? vh - bh : anchor.includes("top") ? 0 : anchor === "center" || anchor === "left" || anchor === "right" ? (vh - bh) / 2 : 0;
    for (const b of box) { b.i.x = ox + b.x; b.i.y = oy + b.y; b.i.w = b.w; b.i.h = b.h; if (b.i.type === "panel") placeChildren(b.i, B); }
  }

  function draw(ctx, vw, vh) {
    ctxNow = ctx; layout(vw, vh); ensure();
    const B = base(), X = { focus, press, ring: o.focusRing !== false };
    for (const w of m.items) paint(ctx, w, B, X);
    if (m.modals.length) {
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(0, 0, vw, vh);
      for (const d of m.modals) paint(ctx, d, B, X);
    }
    aim();
    if (cur && focus) cur.draw(ctx, m.cursor.x, m.cursor.y, cur.w, cur.h);
  }
  // Raw touch/mouse pointers (touch.mjs): a drag that starts on a slider (or a custom widget) follows the finger continuously.
  if (o.pointers) {
    let pd = null;
    const apply = (q) => {
      if (pd.w.type === "slider") sliderX(pd.w, base(), q.x); else pd.w.handle({ type: "move", x: q.x, y: q.y, pressed: true, source: "touch", id: q.id });
    };
    o.pointers.onDown((q) => {
      const w = flat(m.modal ? [m.modal] : m.items).find((x) => (x.type === "slider" || (x.type === "custom" && x.handle)) && hit(x, q));
      if (!w) return;
      pd = { w, id: q.id }; focus = w;
      if (w.type === "slider") apply(q);
    });
    o.pointers.onMove((q) => { if (pd && q.id === pd.id) apply(q); });
    o.pointers.onUp((q) => { if (pd && q.id === pd.id) pd = null; });
  }
  return m;
}

// Rounded-rect path (arcTo works on every canvas, unlike roundRect on older WebViews).
function roundPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Fills a widget box: the skin when there is one, otherwise the vector fill (gradient/colour, radius, shadow, border).
export function boxFill(ctx, w, S, c, state) {
  if (S.skin) { S.skin.pick(state)?.draw(ctx, w.x, w.y, w.w, w.h); return; }
  const g = S.gradient;
  if (!c && !g && !(S.borderColor && S.borderWidth)) return;
  ctx.save();
  if (S.shadow) { ctx.shadowColor = S.shadow.color; ctx.shadowBlur = S.shadow.blur ?? 0; ctx.shadowOffsetX = S.shadow.x ?? 0; ctx.shadowOffsetY = S.shadow.y ?? 0; }
  if (g) {
    const a = ((g[2] ?? 90) * Math.PI) / 180, cx = w.x + w.w / 2, cy = w.y + w.h / 2, L = (Math.abs(Math.cos(a)) * w.w + Math.abs(Math.sin(a)) * w.h) / 2;
    const gr = ctx.createLinearGradient(cx - Math.cos(a) * L, cy - Math.sin(a) * L, cx + Math.cos(a) * L, cy + Math.sin(a) * L);
    gr.addColorStop(0, g[0]); gr.addColorStop(1, g[1]); ctx.fillStyle = gr;
  } else ctx.fillStyle = c;
  if (c || g) {
    if (S.radius) { roundPath(ctx, w.x, w.y, w.w, w.h, S.radius); ctx.fill(); } else ctx.fillRect(w.x, w.y, w.w, w.h);
  }
  ctx.restore();
  if (S.borderColor && S.borderWidth) {
    ctx.save(); ctx.strokeStyle = S.borderColor; ctx.lineWidth = S.borderWidth;
    if (S.radius) { roundPath(ctx, w.x, w.y, w.w, w.h, S.radius); ctx.stroke(); } else ctx.strokeRect(w.x, w.y, w.w, w.h);
    ctx.restore();
  }
}

// X: { focus, press, ring } from the menu. w.draw(ctx, w, state) replaces the built-in rendering of any widget.
function paint(ctx, w, B, X) {
  if (!w.visible) return;
  const isF = w === X.focus, pr = w === X.press, st = { focused: isF, pressed: pr, disabled: w.disabled };
  const S = styleOf(w, B, st), p = S.padding, lh = lineH(S), name = w.disabled ? "disabled" : pr ? "pressed" : isF ? "focused" : "normal";
  const T = (s, x, y, a, color = S.color, extra) => {
    const str = S.uppercase ? String(s).toUpperCase() : s, sh = S.textShadow;
    if (sh) drawText(ctx, S.font, str, x + (sh.x ?? 2), y + (sh.y ?? 2), { align: a, color: sh.color, ...extra });
    drawText(ctx, S.font, str, x, y, { align: a, color, ...extra });
  };
  const rect = (c) => boxFill(ctx, w, S, c, name);
  ctx.save();
  if (w.disabled) ctx.globalAlpha = S.disabledAlpha;
  if (w.scale !== 1) { const cx = w.x + w.w / 2, cy = w.y + w.h / 2; ctx.translate(cx, cy); ctx.scale(w.scale, w.scale); ctx.translate(-cx, -cy); }
  const ty = w.y + (w.h - lh) / 2, fg = isF && !overrides(w, B, st, "color") ? (S.onFocus ?? S.onAccent) : S.color, ring = S.focusColor ?? S.accent;
  // the focus colour fills a focused box unless a focused/pressed style sets its own background
  const on = (c) => (isF && !S.skin && !S.gradient && !overrides(w, B, st, "background") ? ring : c);
  const tx = (a) => (a === "left" ? w.x + p : a === "right" ? w.x + w.w - p : w.x + w.w / 2);
  if (w.draw) w.draw(ctx, w, { ...st, f: w.f, style: S });
  else if (w.type === "button") { rect(on(S.background)); T(w.text, tx(S.align || "center"), ty, S.align || "center", fg); }
  else if (w.type === "toggle") {
    rect(on(S.background)); T(w.text, w.x + p, ty, "left", fg);
    const sx = w.x + w.w - p - 56, sy = w.y + (w.h - 28) / 2;
    ctx.fillStyle = w.value ? S.accent : S.outline; ctx.fillRect(sx, sy, 56, 28);
    ctx.fillStyle = S.color; ctx.fillRect(sx + (w.value ? 30 : 2), sy + 2, 24, 24);
  } else if (w.type === "choice") {
    rect(on(S.background)); T(w.text, w.x + p, ty, "left", fg); T("< " + (w.options[w.index] ?? "") + " >", w.x + w.w - p, ty, "right", fg);
  } else if (w.type === "textField") {
    rect(on(S.background)); T(w.text, w.x + p, ty, "left", fg);
    T(w.value || w.hint, w.x + w.w - p, ty, "right", w.value ? fg : S.hintColor ?? S.outline);
  } else if (w.type === "slider") {
    rect(on(S.background)); T(w.text, w.x + p, w.y + p, "left", fg); T(String(w.value), w.x + w.w - p, w.y + p, "right", fg);
    const tx0 = w.x + p, tw = w.w - 2 * p, tyy = w.y + w.h - p - 8, r = (w.value - w.min) / ((w.max - w.min) || 1);
    ctx.fillStyle = S.outline; ctx.fillRect(tx0, tyy, tw, 8);
    ctx.fillStyle = isF ? fg : S.accent; ctx.fillRect(tx0, tyy, tw * r, 8); ctx.fillRect(tx0 + tw * r - 6, tyy - 6, 12, 20);
  } else if (w.type === "label") T(w.text, w.x + (S.align === "center" ? w.w / 2 : S.align === "right" ? w.w : 0), w.y, S.align, S.color, { maxWidth: w.w });
  else if (w.type === "image") ctx.drawImage(w.img, w.x, w.y, w.w, w.h);
  else if (w.type === "bar") {
    ctx.fillStyle = S.outline; ctx.fillRect(w.x, w.y, w.w, w.h);
    ctx.fillStyle = S.accent; ctx.fillRect(w.x, w.y, w.w * Math.min(1, Math.max(0, w.value / (w.max || 1))), w.h);
  } else if (w.type === "counter") {
    const is = S.iconSize ?? lh;
    if (w.icon) ctx.drawImage(w.icon, w.x, w.y + (w.h - is) / 2, is, is);
    T(String(w.value), w.x + (w.icon ? is + 8 : 0), w.y + (w.h - lh) / 2, "left");
  } else if (w.type === "panel") { rect(S.background); if (w.title) T(w.title, w.x + p, w.y + p, "left"); }
  if (w.type === "panel") for (const c of w.children) paint(ctx, c, B, X);
  if (isF && w.interactive && (S.focusRing ?? X.ring)) {
    ctx.strokeStyle = ring; ctx.lineWidth = S.focusWidth;
    ctx.strokeRect(w.x - S.focusWidth / 2, w.y - S.focusWidth / 2, w.w + S.focusWidth, w.h + S.focusWidth);
  }
  ctx.restore();
}
