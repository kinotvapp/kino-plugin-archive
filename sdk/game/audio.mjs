// Music channel for Kino canvas games (MIT, no dependencies): looping music with fades and crossfades,
// master/music/sfx volumes persisted in kino.storage, and reaction to audio-focus events from Kino.
// Music streams through an <audio> element routed into the shared Web Audio graph (createMediaElementSource), so a
// long track is never decoded to PCM in memory (a 3-minute stereo track would be ~63 MB) and nothing is loaded eagerly.

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
const DUCK = 0.2;

/**
 * audio(snd, { kino, music: {name: url}, createElement(url), timeout }) over a sound() bank.
 * `ready` resolves once the persisted volumes are loaded.
 */
export function audio(snd, o = {}) {
  const kino = o.kino || globalThis.kino, ac = snd.ac, master = snd.master, urls = o.music || {};
  if (!master) throw new Error("audio(): the AudioContext needs createGain");
  const createElement = o.createElement || ((u) => { const a = new Audio(u); a.preload = "auto"; return a; });
  const timeout = o.timeout || ((f, ms) => setTimeout(f, ms));
  const bus = ac.createGain(); bus.connect(master); // music volume * duck
  const volumes = { master: 1, music: 1, sfx: 1 }, touched = new Set();
  let cur = null, ducked = false, focusLost = false, appPaused = false, queue = Promise.resolve();
  const fading = new Set();
  const ramp = (param, v, ms) => {
    const t = ac.currentTime;
    param.cancelScheduledValues?.(t);
    param.setValueAtTime(param.value, t);
    param.linearRampToValueAtTime(v, t + ms / 1000);
  };
  const apply = () => {
    master.gain.value = snd.muted ? 0 : volumes.master;
    snd.sfx.gain.value = volumes.sfx;
    bus.gain.value = volumes.music * (ducked ? DUCK : 1);
  };
  snd.onMute = apply;
  apply();
  const playEl = (t) => { ac.resume?.(); try { t.el.play()?.catch?.(() => {}); } catch { /* autoplay refused; retried on the next gesture/resume */ } };
  const free = (t) => { fading.delete(t); try { t.el.pause(); } catch { /* ignore */ } t.node.disconnect?.(); t.gain.disconnect?.(); };
  const fadeOut = (t, ms) => { ramp(t.gain.gain, 0, ms); fading.add(t); timeout(() => free(t), ms); };
  const paused = () => focusLost || appPaused;
  const begin = (name, loop, fadeMs) => {
    const el = createElement(urls[name] || name);
    el.loop = loop;
    const node = ac.createMediaElementSource(el), gain = ac.createGain();
    node.connect(gain); gain.connect(bus);
    gain.gain.value = fadeMs > 0 ? 0 : 1;
    const t = { name, el, node, gain };
    if (!paused()) playEl(t);
    if (fadeMs > 0) ramp(gain.gain, 1, fadeMs);
    return t;
  };
  const music = {
    get playing() { return !!cur && !paused(); },
    get name() { return cur ? cur.name : null; },
    play(name, { loop = true, fadeMs = 0 } = {}) {
      ac.resume?.();
      if (cur && cur.name === name) return;
      if (cur) { if (fadeMs > 0) fadeOut(cur, fadeMs); else free(cur); }
      cur = begin(name, loop, fadeMs);
    },
    crossfade(name, ms = 1000) { music.play(name, { loop: true, fadeMs: ms }); },
    stop(fadeMs = 0) {
      if (fadeMs > 0) { if (cur) fadeOut(cur, fadeMs); }
      else { if (cur) free(cur); for (const t of [...fading]) free(t); }
      cur = null;
    },
  };
  const pause = () => { if (cur) try { cur.el.pause(); } catch { /* ignore */ } for (const t of [...fading]) free(t); };
  const resume = () => { if (cur && !paused()) playEl(cur); };
  const onFocus = (e) => {
    const f = e && e.focus;
    if (f === "loss" || f === "transient") { focusLost = true; pause(); }
    else if (f === "duck") { ducked = true; ramp(bus.gain, volumes.music * DUCK, 200); }
    else if (f === "gain") { ducked = false; focusLost = false; ramp(bus.gain, volumes.music, 200); resume(); }
  };
  const offs = [
    kino.app?.onAudioFocus?.(onFocus),
    kino.app?.onPause?.(() => { appPaused = true; pause(); }),
    kino.app?.onResume?.(() => { appPaused = false; resume(); }),
  ];
  const persist = () => { const run = queue.then(() => kino.storage.set("kit.volumes", JSON.stringify(volumes))); queue = run.catch(() => {}); return run; };
  const api = {
    music, volumes,
    setVolume(k, v) {
      if (!(k in volumes)) return Promise.resolve();
      volumes[k] = clamp01(v); touched.add(k); apply();
      return persist();
    },
    stop() { for (const off of offs) if (typeof off === "function") off(); music.stop(); if (snd.onMute === apply) snd.onMute = null; },
  };
  api.ready = (async () => {
    try {
      const v = JSON.parse(await kino.storage.get("kit.volumes"));
      for (const k of Object.keys(volumes)) if (!touched.has(k) && v && typeof v[k] === "number") volumes[k] = clamp01(v[k]);
    } catch { /* keep defaults */ }
    apply();
    return api;
  })();
  return api;
}
