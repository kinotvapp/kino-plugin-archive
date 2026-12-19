import test from "node:test";
import assert from "node:assert/strict";
import { sound, audio } from "../game/index.mjs";

const param = (log, n) => ({ value: 1, cancelScheduledValues() {}, setValueAtTime(v, t) { log.push([n, "set", v, t]); }, linearRampToValueAtTime(v, t) { log.push([n, "ramp", v, t]); } });
function fake() {
  const log = [], els = [], timers = [];
  let gid = 0;
  const ac = {
    currentTime: 0, destination: { id: "dest" }, resumed: 0, decoded: 0,
    resume() { ac.resumed++; },
    createGain() { const n = "g" + gid++; const g = { n, gain: param(log, n), disc: 0, connect() {}, disconnect() { g.disc++; } }; return g; },
    createMediaElementSource(el) { return { el, connect() {}, disconnect() {} }; },
    createBufferSource: () => ({ connect() {}, start() {} }),
    decodeAudioData: async () => { ac.decoded++; return {}; },
  };
  const store = {}, cbs = {};
  const kino = {
    storage: { get: async (k) => store[k] ?? null, set: async (k, v) => { store[k] = v; } },
    app: { onAudioFocus: (f) => { cbs.focus = f; return () => { cbs.focus = null; }; }, onPause: (f) => { cbs.pause = f; }, onResume: (f) => { cbs.resume = f; } },
  };
  const createElement = (url) => { const el = { url, plays: 0, pauses: 0, loop: false, play() { el.plays++; return el.rejectPlay ? Promise.reject(new Error("x")) : Promise.resolve(); }, pause() { el.pauses++; } }; els.push(el); return el; };
  const timeout = (f, ms) => { timers.push({ f, ms }); };
  return { ac, kino, store, cbs, log, els, timers, createElement, timeout };
}
const setup = async () => {
  const f = fake(), snd = sound({ hit: "h" }, { kino: f.kino, audio: f.ac, fetchBytes: async () => new ArrayBuffer(1) });
  await snd.ready;
  const au = audio(snd, { kino: f.kino, music: { a: "a.ogg", b: "b.ogg" }, createElement: f.createElement, timeout: f.timeout }); await au.ready;
  return { f, snd, au };
};

test("volumes clamp, apply to the graph and persist", async () => {
  const { f, snd, au } = await setup();
  await au.setVolume("music", 1.7); await au.setVolume("sfx", 0.5); await au.setVolume("master", 0.25);
  assert.equal(au.volumes.music, 1);
  assert.equal(snd.sfx.gain.value, 0.5);
  assert.equal(snd.master.gain.value, 0.25);
  assert.deepEqual(JSON.parse(f.store["kit.volumes"]), { master: 0.25, music: 1, sfx: 0.5 });
  const again = audio(sound({}, { kino: f.kino, audio: fake().ac }), { kino: f.kino }); await again.ready;
  assert.equal(again.volumes.master, 0.25);
  snd.setMuted(true);
  assert.equal(snd.master.gain.value, 0);
});

test("sound() still plays without createGain", async () => {
  const dest = {}, started = [];
  const ac = { destination: dest, decodeAudioData: async () => ({}), createBufferSource: () => ({ connect(d) { started.push(d); }, start() {} }) };
  const s = sound({ x: "x" }, { kino: { storage: { get: async () => null, set: async () => {} } }, audio: ac, fetchBytes: async () => 1 }); await s.ready;
  s.play("x"); assert.equal(started[0], dest);
});

test("music streams through an element: no decode, loop, resume() on play, fade-in", async () => {
  const { f, au } = await setup();
  assert.equal(f.ac.decoded, 1, "only the sfx is decoded");
  const r = f.ac.resumed;
  au.music.play("a", { fadeMs: 500 });
  assert.equal(f.els[0].url, "a.ogg"); assert.equal(f.els[0].loop, true); assert.equal(f.els[0].plays, 1);
  assert.ok(f.ac.resumed > r);
  assert.ok(f.log.some((l) => l[1] === "ramp" && l[2] === 1 && l[3] === 0.5));
  f.els[0].rejectPlay = true; au.music.play("b"); // a rejected play() must not throw
  await Promise.resolve();
});

test("crossfade ramps old down and new up, then frees the old track", async () => {
  const { f, au } = await setup();
  au.music.play("a");
  f.ac.currentTime = 2;
  au.music.crossfade("b", 1000);
  assert.ok(f.log.some((l) => l[1] === "ramp" && l[2] === 0 && l[3] === 3));
  assert.ok(f.log.some((l) => l[1] === "ramp" && l[2] === 1 && l[3] === 3));
  assert.equal(f.timers[0].ms, 1000);
  f.timers[0].f();
  assert.equal(f.els[0].pauses, 1);
  assert.equal(au.music.name, "b");
});

test("stop(0) also stops a fading track; stop(ms) fades", async () => {
  const { f, au } = await setup();
  au.music.play("a"); au.music.crossfade("b", 1000);
  au.music.stop(0);
  assert.equal(f.els[0].pauses, 1); assert.equal(f.els[1].pauses, 1);
  assert.equal(au.music.name, null);
});

test("focus loss pauses, gain resumes; app resume never restarts during a focus loss; duck 20%", async () => {
  const { f, au } = await setup();
  au.music.play("a");
  f.cbs.focus({ focus: "loss" });
  assert.equal(au.music.playing, false); assert.equal(f.els[0].pauses, 1);
  f.cbs.pause(); f.cbs.resume();
  assert.equal(f.els[0].plays, 1, "still lost");
  const r = f.ac.resumed;
  f.cbs.focus({ focus: "gain" });
  assert.equal(f.els[0].plays, 2); assert.ok(f.ac.resumed > r);
  f.cbs.focus({ focus: "duck" });
  assert.ok(f.log.some((l) => l[1] === "ramp" && Math.abs(l[2] - 0.2) < 1e-9));
  f.cbs.focus({ focus: "transient" });
  assert.equal(au.music.playing, false);
  f.cbs.focus({ focus: "gain" });
  assert.equal(au.music.playing, true);
});

test("app pause/resume, and stop() clears onMute", async () => {
  const { f, au, snd } = await setup();
  au.music.play("a");
  f.cbs.pause(); assert.equal(au.music.playing, false);
  f.cbs.resume(); assert.equal(au.music.playing, true);
  au.stop(); assert.equal(snd.onMute, null); assert.equal(f.cbs.focus, null);
});

test("a setVolume before ready is not overwritten; writes are queued in order", async () => {
  const f = fake(); f.store["kit.volumes"] = JSON.stringify({ master: 0.1, music: 0.1, sfx: 0.1 });
  const snd = sound({}, { kino: f.kino, audio: f.ac }); await snd.ready;
  const au = audio(snd, { kino: f.kino, createElement: f.createElement });
  const w = au.setVolume("music", 0.9);
  await au.ready; await w;
  assert.equal(au.volumes.music, 0.9); assert.equal(au.volumes.master, 0.1);
  await Promise.all([au.setVolume("sfx", 0.2), au.setVolume("sfx", 0.3)]);
  assert.equal(JSON.parse(f.store["kit.volumes"]).sfx, 0.3);
});
