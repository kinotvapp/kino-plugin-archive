import nodeTest from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// kino.plugins inside a screen.web page (spec §5e): the same shapes and codes as the plugin runtime's kino.plugins.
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
  return { kino: win.kino, sent, push };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test("kino.plugins is frozen and has call, callAll and providers", () => {
  const { kino } = load();
  assert.ok(Object.isFrozen(kino.plugins));
  assert.equal(Object.keys(kino.plugins).sort().join(), "call,callAll,providers");
});

test("call sends the argument as JSON text and resolves with the provider's value", async () => {
  const { kino, sent, push } = load();
  const p = kino.plugins.call("chat", "say", { character: "guard", text: "hi" });
  await tick();
  const m = sent[1];
  assert.equal(m.op, "plugins.call");
  assert.deepEqual(m.args, { alias: "chat", call: "say", arg: '{"character":"guard","text":"hi"}' });
  push({ id: m.id, result: { text: "Hola" } });
  assert.equal(JSON.stringify(await p), JSON.stringify({ text: "Hola" }));
});

test("an undefined argument crosses as null", async () => {
  const { kino, sent } = load();
  kino.plugins.call("chat", "say");
  await tick();
  assert.equal(sent[1].args.arg, "null");
});

test("the broker's codes reject with .code", async () => {
  const { kino, sent, push } = load();
  const p = kino.plugins.call("chat", "say", {});
  await tick();
  push({ id: sent[1].id, error: { code: "provider_missing", message: "kino.plugins.call: provider_missing" } });
  await assert.rejects(p, (e) => e.code === "provider_missing" && e.message === "kino.plugins.call: provider_missing");
});

test("bad arguments reject bad_input before anything is sent", async () => {
  const { kino, sent } = load();
  const cyclic = {}; cyclic.self = cyclic;
  for (const p of [
    kino.plugins.call(1, "say"),
    kino.plugins.call("chat", null),
    kino.plugins.call("chat", "say", cyclic),
    kino.plugins.call("chat", "say", () => 1),
    kino.plugins.call("chat", "say", "x".repeat(70000)),
    kino.plugins.callAll("chat", "say", null, []),
    kino.plugins.callAll("chat", "say", null, { only: "a/b" }),
    kino.plugins.callAll("chat", "say", null, { only: [1] }),
    kino.plugins.providers(5),
  ]) await assert.rejects(p, (e) => e.code === "bad_input");
  assert.equal(sent.length, 1);
});

test("callAll sends only (or null) and providers the alias", async () => {
  const { kino, sent } = load();
  kino.plugins.callAll("chat", "say", { t: 1 }, { only: ["a/b"] });
  kino.plugins.callAll("chat", "say");
  kino.plugins.providers("chat");
  await tick();
  assert.equal(JSON.stringify(sent[1].args), JSON.stringify({ alias: "chat", call: "say", arg: '{"t":1}', only: ["a/b"] }));
  assert.equal(JSON.stringify(sent[2].args), JSON.stringify({ alias: "chat", call: "say", arg: "null", only: null }));
  assert.equal(sent[3].op, "plugins.providers");
  assert.equal(JSON.stringify(sent[3].args), JSON.stringify({ alias: "chat" }));
});

test("the page's argument cap is contract.json's maxArgBytes (Kino's own byte check stays the real limit)", () => {
  const contract = JSON.parse(fs.readFileSync(new URL("../../../docs/plugins/contract.json", import.meta.url), "utf8"));
  const cap = Number(/var DOOR_MAX_ARG_CHARS = (\d+);/.exec(src)?.[1]);
  assert.equal(cap, contract.manifest.screen.web.pagePlugins.maxArgBytes);
});
