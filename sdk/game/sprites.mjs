// Sprite sheets for Kino canvas games (MIT, no dependencies): one `Sheet` API over Aseprite JSON (array/hash),
// TexturePacker JSON (hash/array), the Piskel MCP's export_atlas JSON, plain grids, loose frame images and single images. Parsing and timing are pure;
// only `Sheet.from*` (image loading) and `AnimPlayer.draw` touch the browser.

const DEFAULT_MS = 100;
const DEFAULT_MAX_TEXTURE = 4096;

const frameOf = (f, defMs, name) => {
  const r = f.frame ?? f, ss = f.spriteSourceSize, sz = f.sourceSize; // Piskel puts x/y/w/h on the frame itself
  return {
    name: f.filename ?? name,
    x: r.x, y: r.y, w: r.w, h: r.h, // the rect as stored in the image (swapped w/h when rotated)
    rotated: !!f.rotated, trimmed: !!f.trimmed,
    sourceW: sz ? sz.w : (f.rotated ? r.h : r.w), sourceH: sz ? sz.h : (f.rotated ? r.w : r.h),
    offX: ss ? ss.x : 0, offY: ss ? ss.y : 0,
    durationMs: (f.duration ?? f.durationMs) > 0 ? (f.duration ?? f.durationMs) : defMs,
  };
};

/** Detects Aseprite / TexturePacker / Piskel, array or hash `frames`. */
export function parseAtlas(json) {
  const entries = Array.isArray(json.frames) ? json.frames.map((f) => [undefined, f]) : Object.entries(json.frames || {});
  const frames = entries.map(([n, f]) => frameOf(f, DEFAULT_MS, n));
  const anims = {};
  for (const t of json.meta?.frameTags || json.tags || []) { // Piskel: top-level `tags`
    const idx = [];
    for (let i = t.from; i <= t.to; i++) idx.push(i);
    const direction = t.direction === "reverse" ? "reverse" : String(t.direction || "").startsWith("pingpong") ? "pingpong" : "forward";
    anims[t.name] = { frames: idx, direction, loop: true };
  }
  const slices = {};
  for (const s of json.meta?.slices || []) if (s.keys?.length) { const b = s.keys[0].bounds; slices[s.name] = { x: b.x, y: b.y, w: b.w, h: b.h }; Object.defineProperty(slices[s.name], "keys", { value: s.keys.map((k) => ({ frame: k.frame ?? 0, ...k.bounds })) }); } // keys: per-frame bounds, kept out of the plain rect
  return { frames, anims, slices };
}

export function gridFrames({ imageW, imageH, frameW, frameH, margin = 0, spacing = 0 }) {
  const out = [];
  for (let y = margin; y + frameH <= imageH - margin; y += frameH + spacing)
    for (let x = margin; x + frameW <= imageW - margin; x += frameW + spacing)
      out.push({ x, y, w: frameW, h: frameH, rotated: false, trimmed: false, sourceW: frameW, sourceH: frameH, offX: 0, offY: 0, durationMs: DEFAULT_MS });
  return out;
}

const sequence = (frames, direction) => {
  if (direction === "reverse") return [...frames].reverse();
  if (direction === "pingpong") return frames.concat(frames.slice(1, -1).reverse());
  return frames;
};

export class AnimPlayer {
  constructor(sheet, def, { fps, loop, onEnd } = {}) {
    this.sheet = sheet;
    this.seq = sequence(def.frames, def.direction);
    this.fps = fps || def.fps || 0; // 0 = use each frame's own duration
    this.loop = loop ?? def.loop;
    this.onEnd = onEnd;
    this.i = 0; this.t = 0; this.done = false;
  }
  get frame() { return this.seq[this.i]; }
  _dur() { return this.fps ? 1000 / this.fps : this.sheet.frames[this.frame].durationMs; }
  update(dtMs) {
    if (this.done) return;
    this.t += dtMs;
    while (this.t >= this._dur()) {
      this.t -= this._dur();
      if (this.i < this.seq.length - 1) this.i++;
      else if (this.loop) this.i = 0;
      else { this.done = true; this.t = 0; this.onEnd?.(); return; }
    }
  }
  draw(ctx, x, y, { flipX = false, flipY = false, alpha = 1, originX = 0, originY = 0, scale = 1 } = {}) {
    this.sheet.drawFrame(ctx, this.frame, x, y, { flipX, flipY, alpha, originX, originY, scale });
  }
}

const defaultLoadImage = async (url) => { const im = new Image(); im.src = url; await im.decode(); return im; };
const defaultLoadJson = async (url) => (await fetch(url)).json();

/**
 * A picture source as a same-origin URL: a plugin file path as it is, or `{ remote: url, maxBytes? }`, which Kino fetches
 * (kino.image.load: the plugin's declared hosts and Kino's TMDB images, https only) and serves at /_kino/img/<id>.
 */
export async function imageUrl(src, o = {}) {
  if (!src || typeof src !== "object") return src;
  if (typeof src.remote !== "string") throw new Error("image source must be a file path or { remote: url }");
  const r = await (o.kino || globalThis.kino).image.load(src.remote, src.maxBytes != null ? { maxBytes: src.maxBytes } : undefined);
  return r.url;
}

function checked(img, o) {
  if (img.width > (o.maxTextureSize || DEFAULT_MAX_TEXTURE) || img.height > (o.maxTextureSize || DEFAULT_MAX_TEXTURE))
    throw new Error(`sprite sheet too large: ${img.width}x${img.height}`);
  return img;
}

export class Sheet {
  constructor(image, frames, anims = {}, slices = {}) {
    this.image = image; this.frames = frames; this.anims = { ...anims }; this.slices = slices;
  }
  /** opts: { loadImage(url), loadJson(url), maxTextureSize } — the first two are injectable for tests. */
  static async fromAtlas(imageUrl, jsonUrl, o = {}) {
    const img = checked(await (o.loadImage || defaultLoadImage)(imageUrl), o);
    const a = parseAtlas(await (o.loadJson || defaultLoadJson)(jsonUrl));
    return new Sheet(img, a.frames, a.anims, a.slices);
  }
  static async fromGrid(imageUrl, g, o = {}) {
    const img = checked(await (o.loadImage || defaultLoadImage)(imageUrl), o);
    return new Sheet(img, gridFrames({ imageW: img.width, imageH: img.height, ...g }));
  }
  static async fromFrames(urls, o = {}) {
    const imgs = await Promise.all(urls.map(async (u) => checked(await (o.loadImage || defaultLoadImage)(u), o)));
    const frames = imgs.map((img) => ({ x: 0, y: 0, w: img.width, h: img.height, rotated: false, trimmed: false, sourceW: img.width, sourceH: img.height, offX: 0, offY: 0, durationMs: DEFAULT_MS, img }));
    return new Sheet(null, frames);
  }
  /** url: a plugin file path, or { remote, maxBytes? } fetched by Kino (see imageUrl). */
  static async fromImage(url, o = {}) { return Sheet.fromFrames([await imageUrl(url, o)], o); }

  define(name, frames, { fps, direction = "forward", loop = true } = {}) {
    this.anims[name] = { frames, direction, loop, ...(fps ? { fps } : {}) };
  }
  anim(name, opts) {
    const def = this.anims[name];
    if (!def) throw new Error(`unknown animation: ${name}`);
    return new AnimPlayer(this, def, opts);
  }
  hitbox(frameIndex = 0) {
    const s = this.slices.hitbox;
    if (s) { // Aseprite slices can change per frame: use the last key at or before this frame
      let b = s;
      for (const k of s.keys || []) if (k.frame <= frameIndex) b = k;
      return { x: b.x, y: b.y, w: b.w, h: b.h };
    }
    const f = this.frames[frameIndex];
    return { x: 0, y: 0, w: f.sourceW, h: f.sourceH };
  }
  drawFrame(ctx, index, x, y, { flipX, flipY, alpha, originX, originY, scale }) {
    const f = this.frames[index], img = f.img || this.image;
    const dx = -originX * f.sourceW + f.offX, dy = -originY * f.sourceH + f.offY; // local, before scale
    const lw = f.rotated ? f.h : f.w, lh = f.rotated ? f.w : f.h; // logical (unrotated) size
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x, y);
    ctx.scale(scale * (flipX ? -1 : 1), scale * (flipY ? -1 : 1));
    if (f.rotated) {
      // stored rotated 90° clockwise: undo it with a −90° turn about the frame's bottom-left corner
      ctx.translate(dx, dy + lh);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(img, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
    } else ctx.drawImage(img, f.x, f.y, f.w, f.h, dx, dy, lw, lh);
    ctx.restore();
  }
}
