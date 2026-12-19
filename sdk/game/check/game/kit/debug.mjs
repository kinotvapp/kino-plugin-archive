// Author tools for Kino canvas games (MIT, no dependencies): an FPS / frame-time meter and a debug overlay that draws
// colliders, physics bodies, rigid bodies, pointers and the camera. Both are free when hidden (no per-frame allocation).

/** Ring of the last `size` frame times. frame(dtMs) each tick; stats() -> { fps, p50, p95, max, drawMs }. */
export function fpsMeter({ size = 120, now = () => globalThis.performance?.now() ?? Date.now() } = {}) {
  const buf = new Float64Array(size), tmp = new Float64Array(size);
  let n = 0, head = 0, t0 = 0, drawMs = 0;
  const out = { fps: 0, p50: 0, p95: 0, max: 0, drawMs: 0 };
  const pct = (p) => tmp[Math.min(n - 1, Math.floor(p * n))];
  const api = {
    frame(dtMs) { buf[head] = dtMs; head = (head + 1) % size; if (n < size) n++; },
    drawStart() { t0 = now(); },
    drawEnd() { drawMs = now() - t0; },
    stats() {
      if (!n) { out.fps = out.p50 = out.p95 = out.max = 0; out.drawMs = drawMs; return out; }
      let sum = 0;
      for (let i = 0; i < n; i++) { tmp[i] = buf[i]; sum += buf[i]; }
      for (let i = 1; i < n; i++) { const x = tmp[i]; let j = i - 1; while (j >= 0 && tmp[j] > x) { tmp[j + 1] = tmp[j]; j--; } tmp[j + 1] = x; } // insertion sort: no allocation
      out.fps = sum > 0 ? 1000 * n / sum : 0; out.p50 = pct(0.5); out.p95 = pct(0.95); out.max = tmp[n - 1]; out.drawMs = drawMs;
      return out;
    },
    /** Paints "60 fps  p50 16.7  p95 18.0  draw 1.2ms" with a dark backing at x,y (logical units). */
    draw(ctx, x = 4, y = 4) {
      const s = api.stats();
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(x, y, 170, 14);
      ctx.fillStyle = s.fps >= 55 ? "#6f6" : s.fps >= 30 ? "#fd4" : "#f64";
      ctx.font = "10px monospace"; ctx.textBaseline = "top";
      ctx.fillText(`${Math.round(s.fps)} fps  p50 ${s.p50.toFixed(1)}  p95 ${s.p95.toFixed(1)}  draw ${s.drawMs.toFixed(1)}ms`, x + 2, y + 2);
      ctx.restore();
    },
  };
  return api;
}

const rectOf = (e) => { const c = e.collider; return c.type === "circle" ? null : { x: e.x + c.offX, y: e.y + c.offY, w: c.w ?? e.w, h: c.h ?? e.h }; };

/**
 * Debug overlay. o: { world, physics, rigid, pointers, camera, key = "F3", visible = false, fps }.
 * onKey(code) toggles on `key` (returns true if it did); draw(ctx) paints world-space things under the camera
 * (collider outlines: solid red, trigger yellow, others cyan; body velocity + contact flags; rigid debugDraw) and then
 * screen-space ones (pointers, camera position, entity/collider counts, fps meter if given). Does nothing while hidden.
 */
export function debugOverlay({ world, physics, rigid, pointers, camera, key = "F3", visible = false, fps } = {}) {
  const o = {
    visible,
    toggle() { o.visible = !o.visible; },
    onKey(code) { if (code !== key) return false; o.toggle(); return true; },
    draw(ctx) {
      if (!o.visible) return;
      ctx.save();
      ctx.lineWidth = 1; ctx.font = "9px monospace";
      if (camera) ctx.translate(-camera.x, -camera.y);
      const cols = world ? world.colliders() : [];
      for (const e of cols) {
        const c = e.collider;
        ctx.strokeStyle = e.trigger ? "#fd4" : e.solid ? "#f55" : "#4df";
        if (c.type === "circle") { ctx.beginPath(); ctx.arc(e.x + c.offX, e.y + c.offY, c.r, 0, Math.PI * 2); ctx.stroke(); }
        else if (c.type === "tiles") {
          for (let r = 0; r < c.rows; r++) for (let q = 0; q < c.cols; q++) if (c.solid(q, r)) ctx.strokeRect(e.x + q * c.size, e.y + r * c.size, c.size, c.size);
        } else { const b = rectOf(e); ctx.strokeRect(b.x, b.y, b.w, b.h); }
        if (e.body) { // physics body: velocity line and contact marks
          const b = c.type === "circle" ? { x: e.x + c.offX - c.r, y: e.y + c.offY - c.r, w: 2 * c.r, h: 2 * c.r } : rectOf(e) || e;
          const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
          ctx.strokeStyle = "#8f8"; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + (e.vx || 0) / 4, cy + (e.vy || 0) / 4); ctx.stroke();
          const k = e.contacts;
          if (k) {
            ctx.fillStyle = "#fff";
            if (k.ground) ctx.fillRect(b.x, b.y + b.h - 1, b.w, 2);
            if (k.ceiling) ctx.fillRect(b.x, b.y - 1, b.w, 2);
            if (k.left) ctx.fillRect(b.x - 1, b.y, 2, b.h);
            if (k.right) ctx.fillRect(b.x + b.w - 1, b.y, 2, b.h);
          }
        }
      }
      if (rigid) rigid.debugDraw(ctx);
      ctx.restore();
      ctx.save();
      ctx.font = "9px monospace"; ctx.textBaseline = "top";
      if (pointers) for (const q of pointers.map.values()) {
        ctx.strokeStyle = q.pressed ? "#f0f" : "#888"; ctx.beginPath(); ctx.arc(q.x, q.y, 10, 0, Math.PI * 2); ctx.stroke();
        if (q.pressed && q.startX !== undefined) { ctx.beginPath(); ctx.moveTo(q.startX, q.startY); ctx.lineTo(q.x, q.y); ctx.stroke(); }
      }
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(4, 20, 150, 12);
      ctx.fillStyle = "#fff";
      ctx.fillText(`cam ${camera ? Math.round(camera.x) + "," + Math.round(camera.y) : "-"}  colliders ${cols.length}`, 6, 22);
      if (world?.layers) { const ls = world.layers(); for (let i = 0; i < ls.length; i++) { ctx.fillStyle = ls[i].visible ? "#fff" : "#888"; ctx.fillText(`${i} ${ls[i].name}${ls[i].parallax !== 1 ? " x" + ls[i].parallax : ""}`, 6, 34 + i * 10); } }
      ctx.restore();
      if (fps) fps.draw(ctx);
    },
  };
  return o;
}
