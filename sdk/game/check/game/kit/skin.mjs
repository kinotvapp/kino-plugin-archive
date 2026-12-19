// Skins for Kino canvas games (MIT, no dependencies): nine-slice boxes and per-state skins built from the author's own
// sprites. A "source" is an image, a { sheet, frame } sprite frame, or an AnimPlayer (animated).

/** Normalises a source into { w, h, draw(ctx, x, y, w, h), update?(dtMs) }. A drawable passes through unchanged. */
export function drawable(src) {
  if (src && typeof src.draw === "function" && "w" in src) return src;
  const rect = () => {
    if (src.sheet) { const f = src.sheet.frames[src.frame ?? 0]; return { img: f.img || src.sheet.image, f }; }
    return { img: src, f: null };
  };
  const d = {
    rect,
    get w() { const r = rect(); return r.f ? r.f.w : r.img.width; },
    get h() { const r = rect(); return r.f ? r.f.h : r.img.height; },
    draw(ctx, x, y, w, h) {
      const { img, f } = rect();
      if (f) ctx.drawImage(img, f.x, f.y, f.w, f.h, x, y, w, h); else ctx.drawImage(img, x, y, w, h);
    },
  };
  if (typeof src.update === "function") d.update = (dt) => src.update(dt);
  return d;
}

/** nineSlice(source, { left, top, right, bottom }) -> drawable: corners keep native size, edges and centre stretch. */
export function nineSlice(src, { left = 0, top = 0, right = 0, bottom = 0 } = {}) {
  const base = drawable(src);
  const sub = (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => {
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
    const r = base.rect();
    ctx.drawImage(r.img, r.f ? r.f.x + sx : sx, r.f ? r.f.y + sy : sy, sw, sh, dx, dy, dw, dh);
  };
  return {
    get w() { return base.w; }, get h() { return base.h; },
    update: base.update,
    draw(ctx, x, y, w, h) {
      // a box smaller than its borders shrinks the borders proportionally instead of overlapping them
      const kx = Math.min(1, w / ((left + right) || 1)), ky = Math.min(1, h / ((top + bottom) || 1));
      const l = left * kx, r = right * kx, t = top * ky, b = bottom * ky, W = base.w, H = base.h;
      const xs = [0, left, W - right, W], ys = [0, top, H - bottom, H], dx = [x, x + l, x + w - r, x + w], dy = [y, y + t, y + h - b, y + h];
      for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) sub(ctx, xs[i], ys[j], xs[i + 1] - xs[i], ys[j + 1] - ys[j], dx[i], dy[j], dx[i + 1] - dx[i], dy[j + 1] - dy[j]);
    },
  };
}

/** skin({ normal, focused, pressed, disabled }) — each state a nine-slice, image, sprite frame or AnimPlayer.
 *  A missing state falls back to `normal`. update(dt) advances every animated state once. */
export function skin(states) {
  const d = {};
  for (const k of Object.keys(states)) d[k] = drawable(states[k]);
  const anims = Object.values(d).filter((x) => x.update);
  return {
    pick: (state) => d[state] || d.normal,
    update(dt) { for (const a of anims) a.update(dt); },
  };
}
