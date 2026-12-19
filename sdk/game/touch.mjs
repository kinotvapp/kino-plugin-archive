// Touch and mouse controls for Kino canvas games (MIT, no dependencies). kino.input gives touch only tap/hold/release/swipe,
// so the kit reads the WebView's raw DOM pointer events: every finger tracked by id, a virtual joystick and on-screen
// buttons that merge into input() (pass `input` and read pressed/held/released/joystick() whatever the device).
// Controls hide themselves, and ignore touches, once the last input came from a remote, keyboard or gamepad.
// Create touch buttons before floating joysticks: a button claims the pointer that lands on it.
import { drawable } from "./skin.mjs";

const NOT_TOUCH = new Set(["remote", "keyboard", "gamepad"]);

/** Live map of active pointers. toLogical(clientX, clientY) -> { x, y } maps CSS px into the game's logical units. */
export function pointers({ target, toLogical } = {}) {
  const map = new Map(), cbs = { down: [], move: [], up: [] };
  if (target.style) target.style.touchAction = "none";
  const at = (e) => (toLogical ? toLogical(e.clientX, e.clientY) : { x: e.clientX, y: e.clientY });
  const fire = (k, q) => { for (const f of cbs[k]) f(q); };
  const onDown = (e) => {
    const { x, y } = at(e), q = { id: e.pointerId, x, y, startX: x, startY: y, type: e.pointerType || "mouse", pressed: true };
    map.set(q.id, q);
    try { target.setPointerCapture?.(e.pointerId); } catch { /* the pointer is already gone */ }
    fire("down", q);
  };
  const onMove = (e) => {
    let q = map.get(e.pointerId);
    if (!q) { // only a mouse moves without being pressed (hover)
      if ((e.pointerType || "mouse") !== "mouse") return;
      q = { id: e.pointerId, x: 0, y: 0, startX: 0, startY: 0, type: "mouse", pressed: false };
      map.set(q.id, q);
    }
    Object.assign(q, at(e));
    fire("move", q);
  };
  const onUp = (e) => {
    const q = map.get(e.pointerId);
    if (!q) return;
    if (e.clientX !== undefined) Object.assign(q, at(e));
    q.pressed = false;
    if (q.type !== "mouse") map.delete(q.id);
    fire("up", q);
  };
  const ev = { pointerdown: onDown, pointermove: onMove, pointerup: onUp, pointercancel: onUp };
  for (const [t, f] of Object.entries(ev)) target.addEventListener(t, f);
  const on = (k) => (cb) => { cbs[k].push(cb); return () => { cbs[k] = cbs[k].filter((f) => f !== cb); }; };
  return {
    map, onDown: on("down"), onMove: on("move"), onUp: on("up"),
    dispose() { for (const [t, f] of Object.entries(ev)) target.removeEventListener(t, f); map.clear(); cbs.down = []; cbs.move = []; cbs.up = []; },
  };
}

const shared = (o) => {
  const P = o.pointers || o.input?.pointers;
  if (!P) throw new Error("touch controls need pointers (pass `pointers` or an `input` made with them)");
  return { P, visible: () => o.showOn === "always" || !o.input || !NOT_TOUCH.has(o.input.source) };
};

/**
 * Virtual joystick. Fixed at x,y by default; with side 'left'|'right' it floats: it appears where the thumb lands in that
 * half of viewW. Reads dx/dy (-1..1), angle (radians), strength (0..1), active; draw(ctx) paints it. o: { x, y, radius,
 * deadzone, side, viewW (number or function), style: { color, alpha }, showOn: 'touch'|'always', input, pointers }.
 */
export function joystick(o = {}) {
  const { radius = 60, deadzone = 0.15, side = null, style = {} } = o, { P, visible } = shared(o);
  const id = { v: null };
  const s = {
    x: o.x ?? 0, y: o.y ?? 0, radius, dx: 0, dy: 0, angle: 0, strength: 0, active: false,
    get visible() { return visible(); },
    draw(ctx) {
      if (!visible() || (side && !s.active)) return;
      ctx.save();
      ctx.globalAlpha = style.alpha ?? 0.5; ctx.strokeStyle = style.color ?? "#ffffff"; ctx.fillStyle = style.color ?? "#ffffff"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(s.x, s.y, radius, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(s.x + s.dx * radius, s.y + s.dy * radius, radius * 0.4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    },
  };
  const aim = (q) => {
    const vx = q.x - s.x, vy = q.y - s.y, d = Math.hypot(vx, vy), str = Math.min(1, d / radius);
    if (str < deadzone) { s.dx = 0; s.dy = 0; s.strength = 0; return; }
    s.dx = (vx / d) * str; s.dy = (vy / d) * str; s.strength = str; s.angle = Math.atan2(vy, vx);
  };
  const offs = [
    P.onDown((q) => {
      o.input?.touched?.(q);
      if (id.v !== null || q.claimed || !visible()) return;
      if (side) {
        const w = typeof o.viewW === "function" ? o.viewW() : o.viewW;
        if (side === "left" ? q.x >= w / 2 : q.x < w / 2) return;
        s.x = q.x; s.y = q.y;
      } else if (Math.hypot(q.x - s.x, q.y - s.y) > radius * 1.5) return;
      id.v = q.id; q.claimed = true; s.active = true; aim(q);
    }),
    P.onMove((q) => { if (q.id === id.v) aim(q); }),
    P.onUp((q) => { if (q.id === id.v) { id.v = null; s.active = false; s.dx = 0; s.dy = 0; s.strength = 0; } }),
  ];
  s.dispose = () => offs.forEach((f) => f());
  o.input?.attach?.(s);
  return s;
}

/**
 * Round on-screen button feeding input() like a key: o: { x, y, r, label | sprite, key, style: { color, font, alpha },
 * showOn, input, pointers }. `held` is true while a finger is on it.
 */
export function touchButton(o = {}) {
  const { r = 40, style = {} } = o, { P, visible } = shared(o);
  const id = { v: null }, spr = o.sprite && drawable(o.sprite);
  const b = {
    x: o.x ?? 0, y: o.y ?? 0, r, key: o.key, held: false,
    get visible() { return visible(); },
    draw(ctx) {
      if (!visible()) return;
      ctx.save();
      ctx.globalAlpha = (style.alpha ?? 0.45) + (b.held ? 0.3 : 0);
      if (spr) spr.draw(ctx, b.x - r, b.y - r, 2 * r, 2 * r);
      else {
        ctx.fillStyle = style.color ?? "#ffffff"; ctx.strokeStyle = style.color ?? "#ffffff"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, Math.PI * 2); ctx.stroke();
        if (o.label) { ctx.font = style.font ?? "bold 28px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(o.label, b.x, b.y); }
      }
      ctx.restore();
    },
  };
  const feed = (type) => o.input?.feed?.({ type, key: o.key, source: "touch" });
  const offs = [
    P.onDown((q) => {
      o.input?.touched?.(q);
      if (id.v !== null || !visible() || Math.hypot(q.x - b.x, q.y - b.y) > r) return;
      id.v = q.id; q.claimed = true; b.held = true; feed("down");
    }),
    P.onUp((q) => { if (q.id === id.v) { id.v = null; b.held = false; feed("up"); } }),
  ];
  b.dispose = () => offs.forEach((f) => f());
  return b;
}
