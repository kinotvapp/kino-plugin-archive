import test from "node:test";
import assert from "node:assert/strict";
import { cutscene } from "../game/index.mjs";

function fake() {
  const cbs = { input: [], pause: [], resume: [] };
  const on = (list) => (cb) => { list.push(cb); return () => { const i = list.indexOf(cb); if (i >= 0) list.splice(i, 1); }; };
  const kino = { input: { on: on(cbs.input) }, app: { onPause: on(cbs.pause), onResume: on(cbs.resume) } };
  const kids = [], parent = { appendChild(el) { kids.push(el); el.parent = parent; }, removeChild(el) { kids.splice(kids.indexOf(el), 1); } };
  const el = {
    style: {}, plays: 0, pauses: 0, ls: {}, attrs: {},
    play() { el.plays++; return Promise.resolve(); }, pause() { el.pauses++; },
    setAttribute(k, v) { el.attrs[k] = v; }, removeAttribute(k) { delete el.attrs[k]; }, load() {},
    addEventListener(t, f) { (el.ls[t] ||= []).push(f); }, removeEventListener(t, f) { el.ls[t] = (el.ls[t] || []).filter((x) => x !== f); },
    remove() { parent.removeChild(el); },
    fire(t) { for (const f of [...(el.ls[t] || [])]) f({}); },
  };
  const send = (list, e) => { for (const f of [...cbs[list]]) f(e); };
  return { kino, parent, kids, el, cbs, send, createElement: (tag) => { assert.equal(tag, "video"); return el; } };
}

test("cutscene plays a full-screen video over the canvas and ends on 'ended'", async () => {
  const f = fake(), ends = [];
  const c = cutscene("intro.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement, onEnd: (r) => ends.push(r) });
  assert.equal(f.el.src, "intro.mp4");
  assert.equal(f.el.playsInline, true);
  assert.equal(f.el.style.position, "fixed");
  assert.equal(f.el.style.objectFit, "contain");
  assert.equal(f.kids.length, 1);
  assert.equal(f.el.plays, 1);
  f.el.fire("ended");
  assert.deepEqual(await c.done, { skipped: false });
  assert.deepEqual(ends, [{ skipped: false }]);
  assert.equal(f.kids.length, 0);
  assert.equal(f.cbs.input.length + f.cbs.pause.length + f.cbs.resume.length, 0);
  f.el.fire("ended");
  assert.equal(ends.length, 1);
});

test("OK, start, A or a tap skips; other keys and releases do not", async () => {
  const f = fake();
  const c = cutscene("x.webm", { kino: f.kino, parent: f.parent, createElement: f.createElement });
  f.send("input", { type: "down", key: "left" });
  f.send("input", { type: "up", key: "ok" });
  assert.equal(f.kids.length, 1);
  f.send("input", { type: "tap", x: 1, y: 2 });
  assert.deepEqual(await c.done, { skipped: true });
  for (const e of [{ type: "down", key: "ok" }, { type: "down", key: "start" }, { type: "down", key: "a" }]) {
    const g = fake();
    const d = cutscene("x.webm", { kino: g.kino, parent: g.parent, createElement: g.createElement });
    g.send("input", e);
    assert.deepEqual(await d.done, { skipped: true });
  }
});

test("skippable:false ignores input; skip() still ends it; pause/resume follow Kino", async () => {
  const f = fake();
  const c = cutscene("x.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement, skippable: false });
  f.send("input", { type: "down", key: "ok" });
  assert.equal(f.kids.length, 1);
  f.send("pause");
  assert.equal(f.el.pauses, 1);
  f.send("resume");
  assert.equal(f.el.plays, 2);
  c.skip();
  assert.deepEqual(await c.done, { skipped: true });
});

test("a video that fails to load ends the cutscene instead of trapping the game", async () => {
  const f = fake();
  const c = cutscene("missing.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement });
  f.el.fire("error");
  assert.deepEqual(await c.done, { skipped: false, failed: true });
  assert.equal(f.kids.length, 0);
});

test("volume follows the kit's master volume and mute", async () => {
  const f = fake();
  cutscene("x.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement, volumes: { master: 0.4, music: 1, sfx: 1 }, muted: true });
  assert.equal(f.el.volume, 0.4);
  assert.equal(f.el.muted, true);
  const g = fake();
  cutscene("x.mp4", { kino: g.kino, parent: g.parent, createElement: g.createElement });
  assert.equal(g.el.volume, undefined);
  assert.equal(g.el.muted, false);
});

test("a refused play() ends an unskippable scene with failed:true and waits for the skip otherwise", async () => {
  const f = fake();
  f.el.play = () => Promise.reject(new Error("NotAllowedError"));
  const c = cutscene("x.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement, skippable: false });
  assert.deepEqual(await c.done, { skipped: false, failed: true });
  assert.equal(f.kids.length, 0);
  const g = fake();
  g.el.play = () => Promise.reject(new Error("NotAllowedError"));
  const d = cutscene("x.mp4", { kino: g.kino, parent: g.parent, createElement: g.createElement });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(g.kids.length, 1);
  d.skip();
  assert.deepEqual(await d.done, { skipped: true });
});

test("a listener that fires while registering can end the scene safely", async () => {
  const f = fake();
  f.kino.input.on = (cb) => { cb({ type: "tap", x: 0, y: 0 }); return () => {}; };
  const c = cutscene("x.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement });
  assert.deepEqual(await c.done, { skipped: true });
});

test("Kino's audio focus pauses, ducks and brings back the cutscene as audio() does with music", async () => {
  const f = fake();
  f.cbs.focus = [];
  f.kino.app.onAudioFocus = (cb) => { f.cbs.focus.push(cb); return () => { f.cbs.focus.splice(f.cbs.focus.indexOf(cb), 1); }; };
  const c = cutscene("x.mp4", { kino: f.kino, parent: f.parent, createElement: f.createElement, volumes: { master: 0.5 } });
  assert.equal(f.el.plays, 1);
  f.send("focus", { focus: "loss" });
  assert.equal(f.el.pauses, 1);
  f.send("resume"); // the game resumed while another app still holds the audio: stays paused
  assert.equal(f.el.plays, 1);
  f.send("focus", { focus: "gain" });
  assert.equal(f.el.plays, 2);
  f.send("focus", { focus: "duck" });
  assert.equal(f.el.volume, 0.1);
  f.send("focus", { focus: "gain" });
  assert.equal(f.el.volume, 0.5);
  c.skip();
  await c.done;
  assert.equal(f.cbs.focus.length, 0);
});
