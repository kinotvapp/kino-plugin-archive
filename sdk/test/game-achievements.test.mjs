import test from "node:test";
import assert from "node:assert/strict";
import { achievements, achievementToast, achievementsMenu } from "../game/achievements.mjs";

const fakeKino = (init = {}, lang = "en", reducedMotion = false) => {
  const store = { ...init };
  return { store, device: { lang, reducedMotion }, storage: { get: async (k) => store[k] ?? null, set: async (k, v) => { await new Promise((r) => setTimeout(r, 1)); store[k] = v; } } };
};
const defs = {
  first: { title: { es: "Primero", en: "First" }, description: { en: "Win once" } },
  coins: { title: "Coins", description: "Collect", goal: 3 },
  secret: { title: "Secret", description: "Shh", hidden: true },
};
const ctxFake = () => { const calls = []; const c = { calls, measureText: (s) => ({ width: String(s).length * 10 }) }; for (const m of ["save", "restore", "translate", "scale", "strokeRect", "drawImage", "beginPath", "fill", "stroke", "fillRect", "fillText", "moveTo", "arcTo", "closePath"]) c[m] = (...a) => calls.push([m, ...a]); return c; };

test("unlock once: callback fires a single time, second unlock is a no-op", async () => {
  const kino = fakeKino(), a = achievements(defs, { kino }), seen = [];
  a.onUnlock((x) => seen.push(x.id));
  assert.equal(await a.unlock("first"), true);
  assert.equal(await a.unlock("first"), false);
  assert.deepEqual(seen, ["first"]);
  assert.equal(a.get("first").unlocked, true);
});

test("progress reaching the goal unlocks; unknown ids are ignored", async () => {
  const a = achievements(defs, { kino: fakeKino() });
  await a.progress("coins", 2); assert.equal(a.get("coins").unlocked, false); assert.equal(a.get("coins").progress, 2);
  await a.progress("coins", 3); assert.equal(a.get("coins").unlocked, true); assert.equal(a.get("coins").progress, 3);
  assert.equal(await a.unlock("nope"), false);
  assert.equal(a.get("nope"), null);
});

test("persistence: a new instance reloads, and quick writes are serialised", async () => {
  const kino = fakeKino(), a = achievements(defs, { kino });
  await Promise.all([a.unlock("first"), a.progress("coins", 2), a.unlock("secret")]);
  const b = achievements(defs, { kino });
  await b.ready;
  assert.equal(b.get("first").unlocked, true); assert.equal(b.get("coins").progress, 2); assert.equal(b.get("secret").unlocked, true);
});

test("hidden achievements are masked in all() until unlocked", async () => {
  const a = achievements(defs, { kino: fakeKino() });
  await a.ready;
  let s = a.all().find((x) => x.id === "secret");
  assert.equal(s.hidden, true); assert.notEqual(s.title, "Secret"); assert.equal(s.description, "");
  await a.unlock("secret");
  s = a.all().find((x) => x.id === "secret");
  assert.equal(s.title, "Secret");
  assert.equal(a.all().length, 3);
});

test("texts follow the language", async () => {
  const a = achievements(defs, { kino: fakeKino({}, "es-419") });
  await a.ready;
  assert.equal(a.get("first").title, "Primero");
});

test("toast queues unlocks, shows one at a time and slides (not when reduced)", async () => {
  const a = achievements(defs, { kino: fakeKino() }), toast = achievementToast(a, { kino: fakeKino(), duration: 1000, slideMs: 200 });
  await a.unlock("first"); await a.unlock("coins");
  assert.equal(toast.current.id, "first"); assert.equal(toast.pending, 1);
  const c = ctxFake(); toast.update(100); toast.draw(c, 800, 600);

  toast.update(5000); assert.equal(toast.current.id, "coins"); assert.equal(toast.pending, 0);
  toast.update(5000); assert.equal(toast.current, null);
  const r = achievementToast(a, { kino: fakeKino({}, "en", true), duration: 1000, slideMs: 200 });
  await a.unlock("secret"); r.update(1);
  assert.equal(r.offset(), 0);
});

test("menu lists every achievement, hidden ones masked, and Back calls onBack", async () => {
  const a = achievements(defs, { kino: fakeKino() });
  await a.ready;
  let back = 0;
  const m = achievementsMenu(a, { onBack: () => back++, kino: fakeKino() });
  const texts = () => m.items.map((i) => i.text);
  assert.equal(m.items.length, 4);
  assert.ok(texts().some((s) => s.includes("0/3")));
  assert.ok(!texts().some((s) => s.includes("Secret")));
  await a.unlock("secret");
  assert.ok(texts().some((s) => s.includes("Secret")));
  m.draw(ctxFake(), 800, 600);
  m.handle({ type: "down", key: "b" }); assert.equal(back, 1);
});

test("corrupt stored value is ignored", async () => {
  for (const bad of ["not json", "[1,2]", "42", "null"]) {
    const a = achievements(defs, { kino: fakeKino({ "kit.achievements": bad }) });
    await a.ready; assert.equal(a.get("first").unlocked, false);
    assert.equal(await a.unlock("first"), true);
  }
});

test("a failed write rejects, leaves no trace, and a retry works", async () => {
  const kino = fakeKino(), set = kino.storage.set; let fail = true, fired = 0;
  kino.storage.set = async (k, v) => { if (fail) throw new Error("disk"); return set(k, v); };
  const a = achievements(defs, { kino }); a.onUnlock(() => fired++);
  await assert.rejects(a.unlock("first"));
  assert.equal(a.get("first").unlocked, false); assert.equal(fired, 0);
  fail = false;
  assert.equal(await a.unlock("first"), true); assert.equal(fired, 1);
});

test("two devices merge: unlocks union, progress max; progress coerces NaN", async () => {
  const kino = fakeKino(), a = achievements(defs, { kino }); await a.ready;
  kino.store["kit.achievements"] = JSON.stringify({ first: { p: 1, u: 5 }, coins: { p: 2 } }); // another device wrote meanwhile
  await a.progress("coins", 1);
  const b = achievements(defs, { kino }); await b.ready;
  assert.equal(b.get("first").unlocked, true); assert.equal(b.get("coins").progress, 2);
  await b.progress("coins", NaN); assert.equal(b.get("coins").progress, 2);
});

test("toast slides while motion is allowed", async () => {
  const a = achievements(defs, { kino: fakeKino() }), toast = achievementToast(a, { kino: fakeKino(), duration: 1000, slideMs: 200 });
  await a.unlock("first"); toast.update(50);
  assert.ok(toast.offset() > 0 && toast.offset() < 1);
  toast.update(300); assert.equal(toast.offset(), 0);
});

test("menu built before ready fills in, shows icons and custom format, and dispose unsubscribes", async () => {
  const kino = fakeKino({ "kit.achievements": JSON.stringify({ first: { p: 1, u: 1 } }) });
  const a = achievements({ ...defs, first: { ...defs.first, icon: { width: 8, height: 8 } } }, { kino });
  const m = achievementsMenu(a, { kino, format: (x) => (x.unlocked ? "OK " : "-- ") + x.title });
  await a.ready; await Promise.resolve();
  assert.equal(m.items[0].text, "OK First");
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.ok(c.calls.some((x) => x[0] === "drawImage"));
  m.dispose(); await a.unlock("coins"); await a.progress("coins", 3);
  assert.equal(m.items[1].text, "-- Coins");
});

test("menu style (skin, gradient, focusColor) reaches the achievement rows", async () => {
  const a = achievements(defs, { kino: fakeKino() }); await a.ready;
  const picked = [], skin = { pick: (n) => (picked.push(n), { draw() {} }) };
  achievementsMenu(a, { kino: fakeKino(), style: { skin } }).draw(ctxFake(), 800, 600);
  assert.ok(picked.includes("focused") && picked.includes("normal"));
  const grad = []; const c = ctxFake(); c.createLinearGradient = (...x) => (grad.push(x), { addColorStop() {} });
  achievementsMenu(a, { kino: fakeKino(), style: { gradient: ["#000", "#fff"] } }).draw(c, 800, 600);
  assert.ok(grad.length >= 3);
  const c2 = ctxFake(); c2.fillRect = (...x) => c2.calls.push(["fillRect", ...x, c2.fillStyle]); achievementsMenu(a, { kino: fakeKino(), style: { focusColor: "#abcdef" } }).draw(c2, 800, 600);
  assert.ok(c2.calls.some((x) => x[0] === "fillRect" && x.at(-1) === "#abcdef"));
});
