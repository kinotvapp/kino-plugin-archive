// Scene manager with transitions for Kino canvas games (MIT, no dependencies). Driven by update(dtMs).
// Scene shape: { enter(data), exit(), update(dt), draw(ctx), input?(ev), pause?(), resume?() }.
const K = (o) => (o && o.kino) || globalThis.kino;
// Transitions that draw one scene at a time swap at the midpoint; the ones that show both swap at the start.
const MID = new Set(["fade", "iris", "pixelate"]);

export function scenes(o = {}) {
  const kino = K(o), reg = new Map(), stack = [];
  let tr = null, off = null;
  // Logical view size (fitScreen's viewW/viewH), never canvas device pixels.
  if (typeof o.size !== "function" && !(o.width > 0 && o.height > 0)) throw new Error("scenes: pass width/height or a size() callback with the logical view size");
  const size = () => { if (o.size) { const v = o.size(); return [v.w ?? v.viewW, v.h ?? v.viewH]; } return [o.width, o.height]; };
  const mkOff = o.offscreen || ((w, h) => {
    const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
    return c;
  });
  const top = () => stack[stack.length - 1]?.scene;
  // Draws a scene, first the scenes under it when it was pushed as an overlay.
  const drawScene = (s, ctx) => {
    let i = stack.findIndex((e) => e.scene === s), j = i;
    while (j > 0 && stack[j].overlay) j--;
    if (i > 0) for (let k = j; k < i; k++) stack[k].scene.draw(ctx);
    s.draw(ctx);
  };
  const settle = () => { if (tr) { if (!tr.applied) tr.apply(); tr = null; } };

  const run = (apply, from, toFn, spec = {}) => {
    const rm = !!kino?.device?.reducedMotion;
    let { type, duration = 400, color = "#000", dir } = spec;
    if (rm && type === "fade") duration = Math.min(duration, 100);
    if (!type || (rm && type !== "fade") || duration <= 0) { apply(); return; }
    tr = { type, duration, color, dir, t: 0, from, applied: false, to: null, apply: () => { tr.applied = true; apply(); tr.to = toFn(); } };
    if (!MID.has(type)) tr.apply();
  };
  const phase = () => tr.t / tr.duration;
  const midReached = () => phase() >= 0.5;
  const shown = () => { // scenes that should update/draw right now
    if (!tr) return [top()];
    if (MID.has(tr.type)) return [midReached() ? tr.to : tr.from];
    return [tr.from, tr.to];
  };

  const api = {
    add(name, scene) { reg.set(name, scene); },
    get current() { return stack[stack.length - 1]?.name ?? null; },
    get busy() { return tr !== null; },
    switch(name, data, spec) {
      const next = reg.get(name); if (!next) throw new Error(`unknown scene ${name}`);
      settle(); const from = top();
      run(() => { from?.exit?.(); stack.pop(); stack.push({ name, scene: next }); next.enter?.(data); }, from, () => next, spec);
    },
    push(name, data, spec, { overlay = false } = {}) {
      const next = reg.get(name); if (!next) throw new Error(`unknown scene ${name}`);
      settle(); const from = top();
      run(() => { from?.pause?.(); stack.push({ name, scene: next, overlay }); next.enter?.(data); }, from, () => next, spec);
    },
    pop(spec) {
      settle(); // a pending push/switch must land before we decide there is something to pop
      if (stack.length < 2) return;
      const from = top();
      run(() => { from.exit?.(); stack.pop(); top().resume?.(); }, from, () => top(), spec);
    },
    input(ev) { if (!tr) top()?.input?.(ev); },
    update(dt) {
      if (tr) {
        const was = midReached();
        tr.t = Math.min(tr.duration, tr.t + dt);
        if (!tr.applied && (tr.t >= tr.duration || midReached())) tr.apply();
        if (was !== midReached() && !tr.applied) tr.apply();
      }
      for (const s of shown()) s?.update?.(dt);
      if (tr && tr.t >= tr.duration) tr = null;
    },
    draw(ctx) {
      if (!tr) { const t = top(); if (t) drawScene(t, ctx); return; }
      const [w, h] = size(), p = phase(), [a, b] = shown();
      const half = p < 0.5 ? p * 2 : (1 - p) * 2; // 0 -> 1 -> 0 around the midpoint
      switch (tr.type) {
        case "fade":
          drawScene(a, ctx); ctx.globalAlpha = half; ctx.fillStyle = tr.color; ctx.fillRect(0, 0, w, h); ctx.globalAlpha = 1;
          break;
        case "crossfade":
          drawScene(a, ctx); ctx.globalAlpha = p; drawScene(b, ctx); ctx.globalAlpha = 1;
          break;
        case "slide": {
          const d = tr.dir || "left", vx = d === "left" ? -1 : d === "right" ? 1 : 0, vy = d === "up" ? -1 : d === "down" ? 1 : 0;
          ctx.save(); ctx.translate(vx * w * p, vy * h * p); drawScene(a, ctx); ctx.restore();
          ctx.save(); ctx.translate(-vx * w * (1 - p), -vy * h * (1 - p)); drawScene(b, ctx); ctx.restore();
          break;
        }
        case "wipe": {
          const d = tr.dir || "right";
          drawScene(a, ctx); ctx.save(); ctx.beginPath();
          if (d === "right") ctx.rect(0, 0, w * p, h); else if (d === "left") ctx.rect(w * (1 - p), 0, w * p, h);
          else if (d === "down") ctx.rect(0, 0, w, h * p); else ctx.rect(0, h * (1 - p), w, h * p);
          ctx.clip(); drawScene(b, ctx); ctx.restore();
          break;
        }
        case "iris": {
          ctx.fillStyle = tr.color; ctx.fillRect(0, 0, w, h);
          ctx.save(); ctx.beginPath(); ctx.arc(w / 2, h / 2, Math.hypot(w, h) / 2 * (1 - half), 0, Math.PI * 2); ctx.clip();
          drawScene(a, ctx); ctx.restore();
          break;
        }
        case "pixelate": {
          const block = 1 + Math.floor(half * 31), sw = Math.max(1, Math.ceil(w / block)), sh = Math.max(1, Math.ceil(h / block));
          if (!off || off.canvas.width !== sw || off.canvas.height !== sh) { const c = mkOff(sw, sh); off = { canvas: c, ctx: c.getContext ? c.getContext("2d") : c }; }
          off.ctx.save(); off.ctx.scale(1 / block, 1 / block); drawScene(a, off.ctx); off.ctx.restore();
          ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(off.canvas, 0, 0, sw, sh, 0, 0, w, h); ctx.restore();
          break;
        }
      }
    },
  };
  return api;
}
