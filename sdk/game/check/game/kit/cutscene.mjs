// Video cutscenes for Kino canvas games (MIT, no dependencies): an mp4/webm from the plugin's own files, full screen over the
// canvas, skipped with OK/A/start or a tap, paused with the game. Kino serves the file with range requests, so it streams.

const SKIP_KEYS = new Set(["ok", "a", "start"]);
/** The volume kept while Kino's audio focus is ducked (as audio()'s music). */
const DUCK = 0.2;

/**
 * cutscene(url, { skippable = true, onEnd, volumes, muted, kino, parent, createElement }) plays `url` in a <video> laid over the
 * page (appended to `parent`, document.body by default) and removes it when it ends. `volumes` (the kit audio()'s `volumes`)
 * sets its volume to the master volume; `muted` (e.g. the sound bank's `muted`) silences it. Returns { done, skip }: `done`
 * resolves (and `onEnd` gets) { skipped } once it is over, plus `failed: true` when the video could not play (a load error, or
 * a refused play() when it can't be skipped), so a bad file never traps the game.
 * Kino's audio focus pauses it (loss, transient), lowers it (duck) and brings it back (gain), as audio() does with music.
 * The press that skips also reaches the game's own input listeners: ignore input until `done`.
 */
export function cutscene(url, o = {}) {
  const kino = o.kino || globalThis.kino, skippable = o.skippable !== false;
  const v = (o.createElement || ((t) => globalThis.document.createElement(t)))("video");
  const parent = o.parent || globalThis.document.body;
  v.src = url;
  v.playsInline = true;
  v.setAttribute?.("playsinline", "");
  v.preload = "auto";
  const volume = o.volumes && Number.isFinite(Number(o.volumes.master)) ? Math.max(0, Math.min(1, Number(o.volumes.master))) : undefined;
  if (volume !== undefined) v.volume = volume;
  v.muted = !!o.muted;
  Object.assign(v.style, { position: "fixed", left: "0", top: "0", width: "100%", height: "100%", objectFit: "contain", background: "#000", zIndex: "2147483000" });
  parent.appendChild(v);
  let over = false, finish, appPaused = false, focusLost = false;
  const offs = [];
  const done = new Promise((r) => { finish = r; });
  // A refused play() (autoplay, a codec) leaves a skippable scene waiting for the person's skip; an unskippable one ends.
  const refused = () => { if (!skippable) end({ skipped: false, failed: true }); };
  const play = () => { try { v.play()?.catch?.(refused); } catch { refused(); } };
  const end = (result) => {
    if (over) return;
    over = true;
    for (const off of offs) off?.();
    v.removeEventListener("ended", ended);
    v.removeEventListener("error", failed);
    try { v.pause(); } catch { /* ignore */ }
    v.removeAttribute?.("src");
    v.load?.(); // frees the decoder
    if (v.remove) v.remove(); else parent.removeChild(v);
    try { o.onEnd?.(result); } catch (e) { globalThis.console?.error(e); }
    finish(result);
  };
  const pause = () => { try { v.pause(); } catch { /* ignore */ } };
  const ended = () => end({ skipped: false });
  const failed = () => end({ skipped: false, failed: true });
  v.addEventListener("ended", ended);
  v.addEventListener("error", failed);
  offs.push(
    kino.input.on((e) => { if (skippable && (e.type === "tap" || (e.type === "down" && SKIP_KEYS.has(e.key)))) end({ skipped: true }); }),
    kino.app.onPause(() => { appPaused = true; pause(); }),
    kino.app.onResume(() => { appPaused = false; if (!over && !focusLost) play(); }),
    kino.app.onAudioFocus?.((e) => {
      const f = e && e.focus;
      if (f === "loss" || f === "transient") { focusLost = true; pause(); }
      else if (f === "duck") { if (volume !== undefined) v.volume = volume * DUCK; else v.volume = DUCK; }
      else if (f === "gain") { focusLost = false; v.volume = volume ?? 1; if (!over && !appPaused) play(); }
    }),
  );
  play();
  return { done, skip: () => end({ skipped: true }) };
}
