// Game engine pieces for Kino canvas games (MIT, no dependencies): fixed-step loop, screen fitting, input,
// collisions, parallax, sound, records and asset loading. Every function takes an injectable `kino`
// (default globalThis.kino) so it runs under Node with a fake.
import { Sheet, imageUrl } from "./sprites.mjs";

const K = (o) => (o && o.kino) || globalThis.kino;
/** How long after a claimed finger lifts Kino's tap or swipe for it may still arrive (they cross a different channel). */
const CLAIM_MS = 400;

/** Fixed timestep loop. o: { hz, maxSteps, kino, now, raf, caf } (now/raf/caf injectable for tests). */
export function loop({ update, draw }, o = {}) {
  const { hz = 60, maxSteps = 5 } = o, kino = K(o), step = 1000 / hz;
  const now = o.now || (() => performance.now());
  const raf = o.raf || ((f) => requestAnimationFrame(f));
  const caf = o.caf || ((h) => cancelAnimationFrame(h));
  let acc = 0, last = null, handle = null, stopped = false, paused = false;
  const frame = (t) => {
    handle = null;
    if (stopped || paused) return;
    if (last !== null) acc += t - last;
    last = t;
    let n = 0;
    while (acc >= step && n < maxSteps) { update(step); acc -= step; n++; }
    if (acc >= step) acc = 0; // backlog beyond maxSteps is dropped, not replayed
    draw(null, acc / step);
    handle = raf(frame);
  };
  const start = () => { last = null; if (handle === null) handle = raf(frame); };
  const offs = [
    kino.app?.onPause?.(() => { paused = true; if (handle !== null) { caf(handle); handle = null; } }),
    kino.app?.onResume?.(() => { if (!paused) return; paused = false; acc = 0; if (!stopped) start(); }),
  ];
  start();
  // onPause/onResume may hand back an unsubscribe function; call it so a stopped loop leaves no handlers behind
  return { stop() { stopped = true; if (handle !== null) { caf(handle); handle = null; } for (const off of offs) if (typeof off === "function") off(); } };
}

/** Fit a canvas to the screen. Logical size per orientation; returns the current layout (updated on device change). */
export function fitScreen(canvas, { landscape, portrait, mode = "integer", pixelArt = true }, o = {}) {
  const kino = K(o), out = { scale: 1, viewW: 0, viewH: 0, offsetX: 0, offsetY: 0 };
  const apply = (d) => {
    const l = d.orientation === "portrait" ? portrait : landscape, dpr = d.dpr || 1;
    const devW = d.width * dpr, devH = d.height * dpr; // width/height are CSS px; scale is chosen in device px
    const scale = Math.max(1, Math.floor(Math.min(devW / l.w, devH / l.h)));
    const fill = mode === "fill";
    const viewW = fill ? Math.ceil(devW / scale) : l.w, viewH = fill ? Math.ceil(devH / scale) : l.h;
    Object.assign(out, { scale, viewW, viewH, offsetX: Math.floor((devW - viewW * scale) / 2), offsetY: Math.floor((devH - viewH * scale) / 2) });
    canvas.width = viewW * scale; canvas.height = viewH * scale;
    const s = canvas.style;
    if (s) Object.assign(s, { position: "absolute", width: (viewW * scale) / dpr + "px", height: (viewH * scale) / dpr + "px", left: out.offsetX / dpr + "px", top: out.offsetY / dpr + "px", imageRendering: pixelArt ? "pixelated" : "auto" });
    const ctx = canvas.getContext?.("2d");
    if (ctx) { ctx.setTransform?.(scale, 0, 0, scale, 0, 0); ctx.imageSmoothingEnabled = !pixelArt; }
  };
  apply(kino.device);
  kino.device.onChange?.(apply);
  return out;
}

/**
 * Input state over kino.input. pressed/released/tapped/swiped last until endFrame(); held until the matching up.
 * o.pointers (from touch.mjs) adds `pointer` (the primary finger/mouse) and lets virtual sticks and touch buttons
 * merge in: joystick() returns the D-pad/arrow keys and any virtual stick as one { dx, dy }; `source` is the last device used.
 * With pointers, Kino's own tap and swipe from a finger a control claimed (joystick, touchButton, touchLook) are dropped while it
 * is down and for CLAIM_MS after it lifts. o.auto: false listens to nothing: the game passes each event to feed() itself
 * (after its dialogue or menu had its turn). o.now is injectable for tests.
 */
export function input(o = {}) {
  const kino = K(o), held = new Set(), pressed = new Set(), released = new Set(), swipes = new Set(), sticks = [], P = o.pointers;
  const now = o.now || (() => performance.now());
  let tap = null, source = null, ptr = null, primary = null, claimedUpAt = -Infinity;
  const claimed = () => {
    if (!P) return false;
    for (const q of P.map.values()) if (q.claimed && q.pressed) return true;
    return now() - claimedUpAt <= CLAIM_MS;
  };
  const feed = (e) => {
    if ((e.type === "tap" || e.type === "swipe") && claimed()) return;
    if (e.source) source = e.source;
    if (e.type === "down") { if (!held.has(e.key)) pressed.add(e.key); held.add(e.key); }
    else if (e.type === "up") { held.delete(e.key); released.add(e.key); }
    else if (e.type === "tap") { tap = { x: e.x, y: e.y }; pressed.add("ok"); }
    else if (e.type === "swipe") swipes.add(e.dir);
  };
  if (o.auto !== false) kino.input.on(feed);
  if (P) {
    P.onDown((q) => { source = q.type === "mouse" ? "mouse" : "touch"; if (primary === null) { primary = q.id; ptr = { x: q.x, y: q.y, pressed: true }; } });
    P.onMove((q) => { if (q.id === primary || (primary === null && q.type === "mouse")) ptr = { x: q.x, y: q.y, pressed: q.pressed }; });
    P.onUp((q) => { if (q.claimed) claimedUpAt = now(); if (q.id === primary) { primary = null; ptr = { x: q.x, y: q.y, pressed: false }; } });
  }
  const axis = (neg, pos) => (held.has(pos) ? 1 : 0) - (held.has(neg) ? 1 : 0);
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  return {
    pressed: (k) => pressed.has(k), held: (k) => held.has(k), released: (k) => released.has(k),
    tapped: () => tap, swiped: (d) => swipes.has(d),
    endFrame() { pressed.clear(); released.clear(); swipes.clear(); tap = null; },
    pointers: P, feed, get source() { return source; }, get pointer() { return ptr; },
    touched(q) { source = q.type === "mouse" ? "mouse" : "touch"; }, // a touch control saw a finger land
    attach(stick) { sticks.push(stick); },
    detach(stick) { const i = sticks.indexOf(stick); if (i >= 0) sticks.splice(i, 1); },
    joystick() {
      let dx = axis("left", "right"), dy = axis("up", "down");
      for (const s of sticks) if (s.active) { dx += s.dx; dy += s.dy; }
      return { dx: clamp(dx), dy: clamp(dy) };
    },
  };
}

/** AABB overlap; edges that merely touch do not count. */
export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const camera = ({ x = 0, y = 0 } = {}) => ({ x, y });

/** layers: [{ sheetOrImage, factor }]; draw tiles each layer horizontally, scrolled by cam.x * factor. */
export function parallax(layers) {
  return {
    draw(ctx, cam, viewW, viewH) {
      for (const { sheetOrImage: s, factor } of layers) {
        const img = s.image || s, w = img.width;
        if (!w) continue;
        let x = -(((cam.x * factor) % w) + w) % w;
        for (; x < viewW; x += w) ctx.drawImage(img, Math.round(x), Math.round(-cam.y * factor), w, img.height);
      }
    },
  };
}

/** Web Audio sound bank. o: { audio (AudioContext), fetchBytes(url) }. Resolves `ready` once decoded; mute persists. */
export function sound(map, o = {}) {
  const kino = K(o), buffers = {};
  const ac = o.audio || new (globalThis.AudioContext || globalThis.webkitAudioContext)();
  const fetchBytes = o.fetchBytes || (async (u) => (await fetch(u)).arrayBuffer());
  kino.app?.onPause?.(() => ac.suspend?.());
  kino.app?.onResume?.(() => ac.resume?.());
  // Shared graph master -> destination, sfx -> master (audio.mjs hangs music off master too). A context without
  // createGain (old fakes) plays straight into the destination.
  const master = ac.createGain?.(), sfx = ac.createGain?.();
  if (master) { master.connect(ac.destination); sfx.connect(master); }
  const api = {
    muted: false, ac, buffers, master, sfx, onMute: null,
    play(name) {
      const b = buffers[name];
      if (api.muted || !b) return;
      ac.resume?.();
      const src = ac.createBufferSource(); src.buffer = b; src.connect(sfx || ac.destination); src.start(0);
    },
    setMuted(v) { api.muted = !!v; api.onMute?.(); return kino.storage.set("kit.muted", api.muted ? "1" : "0"); },
  };
  api.ready = (async () => {
    api.muted = (await kino.storage.get("kit.muted")) === "1";
    api.onMute?.();
    await Promise.all(Object.entries(map).map(async ([n, u]) => { buffers[n] = await ac.decodeAudioData(await fetchBytes(u)); }));
    return api;
  })();
  return api;
}

/** Top scores in kino.storage. add() resolves to the 1-based rank, or 0 when the score did not make the cut. */
export function records(key = "kit.records", keep = 10, o = {}) {
  const kino = K(o);
  let queue = Promise.resolve(); // adds run one after another so two quick scores never overwrite each other
  const load = async () => { try { const v = JSON.parse(await kino.storage.get(key)); return Array.isArray(v) ? v : []; } catch { return []; } };
  return {
    top: load,
    add(score) {
      const run = queue.then(async () => {
        const list = await load();
        list.push(score);
        list.sort((a, b) => b - a);
        const rank = list.indexOf(score) + 1, kept = list.slice(0, keep);
        await kino.storage.set(key, JSON.stringify(kept));
        return rank <= keep ? rank : 0;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}

const glMaxTexture = () => {
  try { const gl = document.createElement("canvas").getContext("webgl"); return gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096; } catch { return 4096; }
};

const defaultLoadImage = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("image " + u)); i.src = u; });

/**
 * images: {name: url | {remote}}; sheets: {name: {image,json} | {image,grid} | {frames:[urls]} | url | {remote}}; sounds: {name:url}.
 * {remote: url, maxBytes?} is fetched by Kino (kino.image.load) and served same-origin.
 * Reports onProgress(done,total), then calls kino.app.ready(). o: { kino, loadImage, loadJson, audio, fetchBytes }.
 */
export async function loadAssets({ images = {}, sheets = {}, sounds = {} } = {}, onProgress, o = {}) {
  const kino = K(o), loadImage = o.loadImage || defaultLoadImage, so = { kino, loadImage, loadJson: o.loadJson, maxTextureSize: o.maxTextureSize || glMaxTexture() };
  const total = Object.keys(images).length + Object.keys(sheets).length + (Object.keys(sounds).length ? 1 : 0);
  let done = 0;
  const tick = (v) => { onProgress?.(++done, total); return v; };
  const assets = { images: {}, sheets: {}, sound: null };
  const jobs = [
    ...Object.entries(images).map(async ([n, u]) => { assets.images[n] = tick(await loadImage(await imageUrl(u, so))); }),
    ...Object.entries(sheets).map(async ([n, d]) => {
      assets.sheets[n] = tick(typeof d === "string" || d.remote ? await Sheet.fromImage(d, so)
        : d.frames ? await Sheet.fromFrames(d.frames, so)
        : d.grid ? await Sheet.fromGrid(d.image, d.grid, so)
        : await Sheet.fromAtlas(d.image, d.json, so));
    }),
  ];
  if (Object.keys(sounds).length) jobs.push(sound(sounds, { kino, audio: o.audio, fetchBytes: o.fetchBytes }).ready.then((s) => { assets.sound = tick(s); }));
  await Promise.all(jobs);
  await kino.app.ready();
  return assets;
}
