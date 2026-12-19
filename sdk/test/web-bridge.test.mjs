import nodeTest from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const NEEDS_KINO_REPO = "needs files of the Kino repo that this template does not have";
const BRIDGE = new URL("../../../app/src/main/assets/web-screen/kino-bridge.js", import.meta.url);
const src = fs.existsSync(BRIDGE) ? fs.readFileSync(BRIDGE, "utf8") : "";
const test = (name, fn) => nodeTest(name, { skip: src ? false : NEEDS_KINO_REPO }, fn);

function load() {
  const sent = [];
  const kinoBridge = { postMessage: (m) => sent.push(JSON.parse(m)), onmessage: null };
  const win = { kinoBridge };
  win.window = win;
  vm.runInNewContext(src, win);
  const push = (o) => kinoBridge.onmessage({ data: JSON.stringify(o) });
  return { kino: win.kino, sent, push, win };
}

test("hello is the first message", () => {
  const { sent } = load();
  assert.deepEqual(sent[0], { op: "hello" });
});

test("storage.set posts JSON and resolves on the matching reply", async () => {
  const { kino, sent, push } = load();
  const p = kino.storage.set("a", "v");
  const m = sent[1];
  assert.equal(m.op, "storage.set");
  assert.deepEqual(m.args, { key: "a", value: "v" });
  push({ id: m.id, result: null });
  assert.equal(await p, null);
});

test("out-of-order replies resolve the right promises; unknown ids are ignored", async () => {
  const { kino, sent, push } = load();
  const p1 = kino.storage.get("a"), p2 = kino.storage.get("b");
  push({ id: 999, result: "x" });
  push({ id: sent[2].id, result: "B" });
  push({ id: sent[1].id, result: "A" });
  assert.equal(await p1, "A");
  assert.equal(await p2, "B");
});

test("error replies reject with .code", async () => {
  const { kino, sent, push } = load();
  const p = kino.haptics.vibrate([10, 20]);
  assert.deepEqual(sent[1].args, { pattern: [10, 20] });
  push({ id: sent[1].id, error: { code: "rate_limited", message: "m" } });
  await assert.rejects(p, (e) => e.code === "rate_limited" && e.message === "m");
});

test("input push reaches every listener", () => {
  const { kino, push } = load();
  const a = [], b = [];
  kino.input.on((e) => a.push(e));
  kino.input.on((e) => b.push(e));
  push({ type: "input", input: { type: "down", key: "ok", source: "remote" } });
  assert.equal(a[0].key, "ok");
  assert.equal(b.length, 1);
});

test("device push updates kino.device, haptics.available and fires onChange", () => {
  const { kino, push } = load();
  let seen = null;
  kino.device.onChange((d) => (seen = d));
  push({ type: "device", device: { kind: "phone", width: 10, haptics: { device: true, gamepad: false } } });
  assert.equal(kino.device.kind, "phone");
  assert.equal(kino.device.haptics, undefined);
  assert.equal(seen.width, 10);
  assert.deepEqual({ ...kino.haptics.available }, { device: true, gamepad: false });
});

test("pause/resume reach their callbacks; ops carry args", () => {
  const { kino, push, sent } = load();
  const log = [];
  kino.app.onPause(() => log.push("p"));
  kino.app.onResume(() => log.push("r"));
  push({ type: "pause" }); push({ type: "resume" });
  assert.deepEqual(log, ["p", "r"]);
  kino.app.setOrientation("portrait"); kino.input.setCursor("none"); kino.input.capturePointer(true);
  assert.deepEqual(sent.slice(1).map((m) => [m.op, m.args]), [
    ["app.setOrientation", { value: "portrait" }],
    ["input.setCursor", { name: "none" }],
    ["input.capturePointer", { on: true }],
  ]);
});

test("window.kino is frozen", () => {
  const { kino } = load();
  assert.ok(Object.isFrozen(kino));
});

test("storage.set carries ttlMs and stringifies a missing value like the runtime", () => {
  const { kino, sent } = load();
  kino.storage.set("a", "v", { ttlMs: 500 });
  kino.storage.set("b");
  assert.deepEqual(sent[1].args, { key: "a", value: "v", ttlMs: 500 });
  assert.deepEqual(sent[2].args, { key: "b", value: "undefined" });
});

test("kino.room is frozen with the runtime's ops and shapes", async () => {
  const { kino, sent, push } = load();
  assert.ok(Object.isFrozen(kino.room));
  assert.deepEqual(Object.keys(kino.room).sort(), ["close", "inbox", "join", "members", "open", "send", "state"]);
  const m = kino.room.members({ session: "s", extra: 1 });
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(sent[1].args, { op: "members", session: "s" });
  push({ id: sent[1].id, result: { members: ["a", "b"] } });
  assert.deepEqual([...(await m)], ["a", "b"]);
  const s = kino.room.send({ x: 1 }, { to: "t" });
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(sent[2].args, { op: "send", to: "t", payload: '{"x":1}' });
  push({ id: sent[2].id, result: {} });
  assert.equal(await s, undefined);
  await assert.rejects(kino.room.send([1]), (e) => e.code === "bad_request");
  await assert.rejects(kino.room.open({ ttlMin: Infinity }), (e) => e.code === "bad_request");
  await assert.rejects(kino.room.open(5), (e) => e.code === "bad_request");
});

test("every listener registration returns an unsubscribe that removes only that listener", () => {
  const { kino, push } = load();
  const cases = [
    ["input.on", (cb) => kino.input.on(cb), () => push({ type: "input", input: { type: "down" } })],
    ["app.onPause", (cb) => kino.app.onPause(cb), () => push({ type: "pause" })],
    ["app.onResume", (cb) => kino.app.onResume(cb), () => push({ type: "resume" })],
    ["device.onChange", (cb) => kino.device.onChange(cb), () => push({ type: "device", device: {} })],
  ];
  for (const [name, reg, fire] of cases) {
    let a = 0, b = 0;
    const off = reg(() => a++);
    reg(() => b++);
    assert.equal(typeof off, "function", name);
    fire(); off(); off(); fire();
    assert.equal(a, 1, name);
    assert.equal(b, 2, name);
  }
});

test("storage.set rejects a bad ttlMs on the page; room.send checks the payload size", async () => {
  const { kino, sent } = load();
  for (const t of [NaN, Infinity, 0, 1.5, "5"]) {
    await assert.rejects(kino.storage.set("a", "v", { ttlMs: t }), (e) => e.code === "invalid_request");
  }
  await assert.rejects(kino.room.send({ x: "y".repeat(9000) }), (e) => e.code === "bad_request");
  assert.equal(sent.length, 1);
});

test("kino.motion: start/stop carry their args, on() gets pushes and returns an unsubscribe, available from device", () => {
  const { kino, sent, push } = load();
  assert.deepEqual({ ...kino.motion.available }, { gyro: false, accel: false, tilt: false });
  push({ type: "device", device: { kind: "phone", motion: { gyro: true, accel: true, tilt: false } } });
  assert.deepEqual({ ...kino.motion.available }, { gyro: true, accel: true, tilt: false });
  assert.equal(kino.device.motion, undefined);
  kino.motion.start({ rate: "ui", kinds: ["tilt"] });
  kino.motion.start();
  kino.motion.stop();
  assert.deepEqual(sent.slice(1).map((m) => [m.op, m.args]), [
    ["motion.start", { rate: "ui", kinds: ["tilt"] }],
    ["motion.start", {}],
    ["motion.stop", {}],
  ]);
  const got = [];
  const off = kino.motion.on((e) => got.push(e));
  push({ type: "motion", tilt: { pitch: 1, roll: 2, yaw: 3 }, t: 10 });
  off();
  push({ type: "motion", tilt: { pitch: 0, roll: 0, yaw: 0 }, t: 20 });
  assert.equal(got.length, 1);
  assert.equal(got[0].tilt.roll, 2);
  assert.ok(Object.isFrozen(kino.motion));
});

test("kino.app.prompt posts only the known options and resolves with the reply (null on cancel)", async () => {
  const { kino, sent, push } = load();
  const p = kino.app.prompt({ title: "Name", hint: "h", initial: "a", maxLength: 10, kind: "text", extra: 1 });
  assert.deepEqual([sent[1].op, sent[1].args], ["app.prompt", { title: "Name", hint: "h", initial: "a", maxLength: 10, kind: "text" }]);
  push({ id: sent[1].id, result: "Ana" });
  assert.equal(await p, "Ana");
  const q = kino.app.prompt();
  assert.deepEqual(sent[2].args, {});
  push({ id: sent[2].id, result: null });
  assert.equal(await q, null);
});

test("kino.app.go posts the go and resolves with Kino's answer", async () => {
  const { kino, sent, push } = load();
  const p = kino.app.go({ titleByIds: { tmdb: 603, kind: "movie" } });
  assert.deepEqual([sent[1].op, sent[1].args], ["app.go", { go: { titleByIds: { tmdb: 603, kind: "movie" } } }]);
  push({ id: sent[1].id, result: true });
  assert.equal(await p, true);
  const q = kino.app.go({ search: { q: "x" } });
  push({ id: sent[2].id, error: { code: "needs_press", message: "m" } });
  await assert.rejects(q, (e) => e.code === "needs_press");
});

test("kino.app.onAudioFocus gets Kino's focus pushes and returns an unsubscribe", () => {
  const { kino, push } = load();
  const got = [];
  const off = kino.app.onAudioFocus((e) => got.push(e.focus));
  push({ type: "audioFocus", focus: "duck" });
  push({ type: "audioFocus", focus: "gain" });
  off();
  push({ type: "audioFocus", focus: "loss" });
  assert.deepEqual(got, ["duck", "gain"]);
});

test("a focus listener added later hears the current focus first, unless it is the normal gain", async () => {
  const { kino, push } = load();
  push({ type: "audioFocus", focus: "transient" });
  const got = [];
  kino.app.onAudioFocus((e) => got.push(e.focus));
  assert.deepEqual(got, [], "never synchronously, before the caller holds its unsubscribe");
  await Promise.resolve();
  assert.deepEqual(got, ["transient"]);
  const off = kino.app.onAudioFocus((e) => got.push("late:" + e.focus));
  off();
  await Promise.resolve();
  assert.deepEqual(got, ["transient"], "a listener removed at once hears nothing");
  push({ type: "audioFocus", focus: "gain" });
  const after = [];
  kino.app.onAudioFocus((e) => after.push(e.focus));
  await Promise.resolve();
  assert.deepEqual(after, []);
});

test("kino.image.load and pick post their args and resolve with Kino's picture", async () => {
  const { kino, sent, push } = load();
  assert.ok(Object.isFrozen(kino.image));
  const p = kino.image.load("https://cdn.example.com/a.png", { maxBytes: 5000, extra: 1 });
  kino.image.load("https://cdn.example.com/b.png");
  const q = kino.image.pick();
  assert.deepEqual(sent.slice(1).map((m) => [m.op, m.args]), [
    ["image.load", { url: "https://cdn.example.com/a.png", maxBytes: 5000 }],
    ["image.load", { url: "https://cdn.example.com/b.png" }],
    ["image.pick", {}],
  ]);
  const img = { id: "0123456789abcdef", url: "/_kino/img/0123456789abcdef", width: 2, height: 3 };
  push({ id: sent[1].id, result: img });
  assert.deepEqual({ ...(await p) }, img);
  push({ id: sent[3].id, error: { code: "cancelled", message: "cancelled" } });
  await assert.rejects(q, (e) => e.code === "cancelled");
});

test("kino.packs: ops carry their args, on() gets pushes and returns an unsubscribe", async () => {
  const { kino, sent, push } = load();
  const l = kino.packs.list();
  kino.packs.download("ch2", { background: true });
  kino.packs.download("ch3");
  kino.packs.cancel("ch2");
  kino.packs.remove("ch3");
  assert.deepEqual(sent.slice(1).map((m) => [m.op, m.args]), [
    ["packs.list", {}],
    ["packs.download", { id: "ch2", background: true }],
    ["packs.download", { id: "ch3" }],
    ["packs.cancel", { id: "ch2" }],
    ["packs.remove", { id: "ch3" }],
  ]);
  push({ id: sent[1].id, result: [{ id: "ch2", state: "absent" }] });
  assert.equal((await l)[0].id, "ch2");
  const got = [];
  const off = kino.packs.on((e) => got.push(e));
  push({ type: "packs", id: "ch2", state: "downloading", progress: 0.5 });
  off();
  push({ type: "packs", id: "ch2", state: "ready", progress: 1 });
  assert.equal(JSON.stringify(got), JSON.stringify([{ id: "ch2", state: "downloading", progress: 0.5 }]));
  assert.ok(Object.isFrozen(kino.packs));
});

test("kino.script.call posts script.call and resolves with the script's answer; on() gets kino.web.post's messages", async () => {
  const { kino, sent, push } = load();
  assert.ok(Object.isFrozen(kino.script));
  const p = kino.script.call("hello", { who: "Ana" });
  assert.deepEqual([sent[1].op, sent[1].args], ["script.call", { name: "hello", arg: { who: "Ana" } }]);
  push({ id: sent[1].id, result: { text: "hola Ana" } });
  assert.equal(JSON.stringify(await p), JSON.stringify({ text: "hola Ana" }));
  kino.script.call("ping");
  assert.deepEqual(sent[2].args, { name: "ping", arg: null });
  const q = kino.script.call("nope");
  push({ id: sent[3].id, error: { code: "not_found", message: "m" } });
  await assert.rejects(q, (e) => e.code === "not_found");
  const got = [];
  const off = kino.script.on((m) => got.push(m));
  push({ type: "script", message: { line: "hi" } });
  off();
  push({ type: "script", message: { line: "gone" } });
  assert.equal(JSON.stringify(got), JSON.stringify([{ line: "hi" }]));
});
