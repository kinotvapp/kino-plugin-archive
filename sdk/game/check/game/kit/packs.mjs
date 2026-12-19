// Downloadable content packs (chapters) for Kino canvas games (MIT, no dependencies). Kino downloads the files for the page
// (it has no network) and serves them at /packs/<id>/<path> once a pack is `ready`. Over kino.packs: list(), download(id,
// { background }), cancel(id), remove(id), on(cb) -> unsubscribe, events { id, state, progress } with progress 0..1.
import { loadAssets } from "./engine.mjs";
import { t } from "./text.mjs";
import { bar, label, panel } from "./ui.mjs";

const K = (o) => (o && o.kino) || globalThis.kino;
const ID = /^[a-z0-9-]{1,40}$/;

/**
 * Resolves when pack [id] is ready; rejects when it fails or is unknown. With `download` (default) an absent or failed pack
 * is requested in the foreground; with `download: false` it only waits for a download someone else started.
 * `onProgress(progress 0..1)` follows this pack's events.
 */
export async function awaitPack(id, { onProgress, download = true, kino } = {}) {
  const k = K({ kino });
  return new Promise((resolve, reject) => {
    let off = null, over = false;
    const end = (fn, v) => { if (over) return; over = true; off?.(); fn(v); };
    const see = (state, progress) => {
      if (state === "ready") { onProgress?.(1); end(resolve); }
      else if (state === "failed") end(reject, new Error(`pack "${id}" failed to download`));
      else if (progress != null && state !== "absent") onProgress?.(progress);
    };
    off = k.packs.on((e) => { if (e.id === id) see(e.state, e.progress); });
    k.packs.list().then((all) => {
      const p = all.find((x) => x.id === id);
      if (!p) return end(reject, new Error(`unknown pack "${id}"`));
      if (p.state === "ready") return end(resolve);
      if (p.state === "absent" || p.state === "failed") {
        if (!download) return p.state === "failed" ? end(reject, new Error(`pack "${id}" failed to download`)) : undefined;
        return k.packs.download(id, { background: false }).catch((e) => end(reject, e));
      }
    }, (e) => end(reject, e));
  });
}

/**
 * A ui panel (label + bar) that follows pack `o.id`. Customise with `o.text(state, progress, title) -> string`, `o.width`,
 * `o.height`, `o.style` and any panel option (layout, gap, anchor...); `o.barStyle` styles the bar. `.dispose()` unsubscribes.
 */
export function packProgress(o = {}) {
  const k = K(o), id = o.id;
  let title = { es: id, en: id }, state = "absent", progress = 0;
  const fmt = o.text || ((s, p, ti) => `${t(ti, undefined, k)} ${Math.round(p * 100)}%`);
  const lab = label(fmt(state, progress, title), { style: o.labelStyle });
  const b = bar({ value: 0, max: 1 }, { style: { width: o.width ?? 240, height: o.height ?? 20, ...o.barStyle } });
  const apply = () => { b.value = progress; lab.text = fmt(state, progress, title); };
  const { id: _i, kino: _k, text: _t, width: _w, height: _h, barStyle: _b, labelStyle: _l, ...panelOpts } = o;
  const w = panel([lab, b], { gap: 6, ...panelOpts });
  const off = k.packs.on((e) => { if (e.id === id) { state = e.state; progress = e.progress ?? progress; apply(); } });
  k.packs.list().then((all) => {
    const p = all.find((x) => x.id === id);
    if (p) { title = p.title ?? title; state = p.state; progress = p.progress ?? 0; apply(); }
  }, () => {});
  w.dispose = off;
  return w;
}

/**
 * The kit's loadAssets for a pack's files: relative names resolve under /packs/<pack>/, absolute ones (a leading `/` or a
 * scheme) stay as they are. Same arguments and result as loadAssets; `pack` is the id. (Named apart so the index can export both.)
 */
export function loadPackAssets({ pack, images = {}, sheets = {}, sounds = {} } = {}, onProgress, o = {}) {
  if (!ID.test(String(pack))) throw new Error(`loadPackAssets: pack id "${String(pack).slice(0, 40)}" is not a pack id (a-z0-9-)`);
  const u = (x) => (typeof x !== "string" || x.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(x) ? x : `/packs/${pack}/${x}`);
  const map = (m, f) => Object.fromEntries(Object.entries(m).map(([n, v]) => [n, f(v)]));
  const sheet = (d) => (typeof d === "string" ? u(d)
    : d.frames ? { ...d, frames: d.frames.map(u) }
    : { ...d, image: u(d.image), ...(d.json !== undefined ? { json: u(d.json) } : {}) });
  return loadAssets({ images: map(images, u), sheets: map(sheets, sheet), sounds: map(sounds, u) }, onProgress, o);
}
