// 2.5D perspective tools for Kino canvas games (MIT, no dependencies): a perspective camera, depth-sorted
// billboard sprites, a mode-7 style ground plane drawn per scanline on canvas 2D, an isometric projection
// and a stable depth sort. Not a 3D engine. World axes: x right, y up, z forward; screen y grows down.

export const depthSort = (items, key = "depth") => [...items].sort((a, b) => b[key] - a[key]); // Array sort is stable

export const camera3d = ({ fov = 60, x = 0, y = 0, z = 0, yaw = 0, pitch = 0, near = 0.1, far = 1000, viewW, viewH } = {}) => {
  const cam = {
    fov, x, y, z, yaw, pitch, near, far, viewW, viewH,
    get focal() { return viewH / 2 / Math.tan((this.fov * Math.PI) / 360); },
    project(px, py, pz) {
      const dx = px - this.x, dy = py - this.y, dz = pz - this.z;
      const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
      const fwd = dx * sy + dz * cy, right = dx * cy - dz * sy;
      const sp = Math.sin(this.pitch), cp = Math.cos(this.pitch);
      const depth = fwd * cp + dy * sp, up = dy * cp - fwd * sp;
      if (depth < this.near || depth > this.far) return null;
      const scale = this.focal / depth;
      return { sx: this.viewW / 2 + right * scale, sy: this.viewH / 2 - up * scale, scale, depth };
    },
    lookAt(tx, ty, tz) {
      const dx = tx - this.x, dy = ty - this.y, dz = tz - this.z;
      this.yaw = Math.atan2(dx, dz);
      this.pitch = Math.atan2(dy, Math.hypot(dx, dz));
    },
  };
  return cam;
};

export const billboards = (ctx, cam, items) => {
  const seen = [];
  for (const it of items) {
    const p = cam.project(it.x, it.y, it.z);
    if (p) seen.push({ it, p, depth: p.depth });
  }
  for (const { it, p } of depthSort(seen)) {
    const bottom = (it.anchor ?? "bottom") === "bottom";
    if (typeof it.sprite.draw === "function") {
      it.sprite.draw(ctx, p.sx, p.sy, { scale: p.scale, originX: 0.5, originY: bottom ? 1 : 0.5 });
    } else {
      const w = it.w * p.scale, h = it.h * p.scale;
      ctx.drawImage(it.sprite, p.sx - w / 2, p.sy - (bottom ? h : h / 2), w, h);
    }
  }
  return seen.length;
};

const patterns = new WeakMap(); // image -> { ctx, pattern }; created once per image

// Mode-7 floor: for each scanline the real ray-plane intersection (y = 0) gives the texture-space segment under
// the row's left/right edges; one affine transform maps it onto the row and one pattern fill tiles any number
// of repeats, rotated by yaw. `rows` renders at a lower resolution (taller rows).
export const groundPlane = (ctx, cam, { image, tile = 1, horizon, rows = cam.viewH, fog = null }) => {
  const { viewW: W, viewH: H, focal } = cam;
  if (cam.y <= 0) return; // camera must be above the floor (y = 0)
  const sp = Math.sin(cam.pitch), cp = Math.cos(cam.pitch), sy = Math.sin(cam.yaw), cy = Math.cos(cam.yaw);
  const hz = H / 2 + Math.tan(cam.pitch) * focal; // same horizon as project()
  const shift = (horizon ?? hz) - hz;
  const ku = image.width / tile, kv = image.height / tile; // world units -> texture pixels
  const hit = (px, r) => { // floor point under screen pixel (px, r), or null above the horizon / beyond far
    const up = -(r - shift - H / 2) / focal, right = (px - W / 2) / focal;
    const fwd = cp - up * sp, dy = sp + up * cp;
    if (dy >= -1e-9) return null;
    const t = -cam.y / dy;
    if (t > cam.far) return null;
    return { u: (cam.x + t * (right * cy + fwd * sy)) * ku, v: (cam.z + t * (fwd * cy - right * sy)) * kv, t };
  };
  let cached = patterns.get(image);
  if (!cached || cached.ctx !== ctx) patterns.set(image, (cached = { ctx, pattern: ctx.createPattern(image, "repeat") }));
  const step = H / rows;
  for (let r = Math.max(0, Math.floor(hz + shift) + 1); r < H; r += step) {
    const A = hit(0, r), B = hit(W, r), A2 = hit(0, r + step), C = hit(W / 2, r);
    if (!A || !B || !A2 || !C) continue;
    const e1u = B.u - A.u, e1v = B.v - A.v, e2u = A2.u - A.u, e2v = A2.v - A.v;
    const det = e1u * e2v - e1v * e2u;
    if (Math.abs(det) < 1e-12) continue;
    const a = (W * e2v) / det, c = (-W * e2u) / det, b = (-step * e1v) / det, d = (step * e1u) / det;
    ctx.save();
    ctx.transform(a, b, c, d, -(a * A.u + c * A.v), r - (b * A.u + d * A.v));
    ctx.fillStyle = cached.pattern;
    ctx.beginPath();
    // the row's screen rectangle (0,r,W,step) mapped back to texture space: A, B, B + e2, A + e2 (full width)
    ctx.moveTo(A.u, A.v); ctx.lineTo(B.u, B.v); ctx.lineTo(B.u + e2u, B.v + e2v); ctx.lineTo(A.u + e2u, A.v + e2v);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    if (fog) {
      const f = Math.max(0, Math.min(1, (C.t - fog.start) / (fog.end - fog.start)));
      if (f > 0) {
        const prev = ctx.globalAlpha;
        ctx.globalAlpha = f; ctx.fillStyle = fog.color; ctx.fillRect(0, r, W, step);
        ctx.globalAlpha = prev;
      }
    }
  }
};

export const iso = ({ tileW, tileH }) => ({
  toScreen: (col, row, height = 0) => ({ x: ((col - row) * tileW) / 2, y: ((col + row) * tileH) / 2 - height }),
  toWorld: (x, y) => {
    const a = x / (tileW / 2), b = y / (tileH / 2);
    return { col: (a + b) / 2, row: (b - a) / 2 };
  },
  sort: (items) => [...items].sort((p, q) => p.col + p.row - (q.col + q.row) || (p.height ?? 0) - (q.height ?? 0)),
});
