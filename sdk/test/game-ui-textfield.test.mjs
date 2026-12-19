import test from "node:test";
import assert from "node:assert/strict";
import { menu, textField } from "../game/ui.mjs";
import * as kit from "../game/index.mjs";

const ctxFake = () => {
  const calls = [];
  const c = { calls, measureText: (s) => ({ width: String(s).length * 10 }) };
  for (const m of ["save", "restore", "translate", "scale", "strokeRect", "drawImage", "beginPath", "rect", "fill", "stroke", "fillRect"]) c[m] = (...a) => calls.push([m, ...a]);
  c.fillText = (...a) => calls.push(["fillText", ...a]);
  return c;
};
const tick = () => new Promise((r) => setImmediate(r));

function fakeKino(answers) {
  const asked = [];
  return { asked, kino: { app: { prompt: (o) => { asked.push(o); return Promise.resolve(answers.shift()); } } } };
}

test("textField: OK opens Kino's prompt with the field's settings and takes the reply", async () => {
  const { kino, asked } = fakeKino(["Ana", null]);
  const got = [];
  const m = menu({ kino });
  const f = m.add(textField("Name", { kind: "text", maxLength: 12, value: "Bo", hint: "Your name" }, (v) => got.push(v)));
  const ctx = ctxFake();
  m.draw(ctx, 1280, 720);
  assert.ok(ctx.calls.some((c) => c[0] === "fillText" && c[1] === "Bo"));
  m.handle({ type: "down", key: "ok" });
  assert.deepEqual(asked[0], { title: "Name", hint: "Your name", initial: "Bo", maxLength: 12, kind: "text" });
  await tick();
  assert.equal(f.value, "Ana");
  assert.deepEqual(got, ["Ana"]);
  // Cancel (null) keeps the value and calls nothing.
  m.handle({ type: "down", key: "ok" });
  await tick();
  assert.equal(f.value, "Ana");
  assert.deepEqual(got, ["Ana"]);
});

test("textField: one prompt at a time, taps open it too, and the default kind is text", async () => {
  let resolve;
  const asked = [];
  const kino = { app: { prompt: (o) => { asked.push(o); return new Promise((r) => (resolve = r)); } } };
  const m = menu({ kino });
  const f = m.add(textField("Code", { kind: "code", maxLength: 6 }));
  m.draw(ctxFake(), 1280, 720);
  m.handle({ type: "tap", x: f.x + 5, y: f.y + 5, source: "touch" });
  m.handle({ type: "down", key: "ok" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].kind, "code");
  resolve("ABC123");
  await tick();
  assert.equal(f.value, "ABC123");
  assert.equal(kit.textField, textField);
  assert.equal(textField("x").kind, "text");
});

test("textField keeps the widget contract: style per state and the draw hook", () => {
  const { kino } = fakeKino([]);
  const m = menu({ kino });
  let drawn = 0;
  m.add(textField("A", {}, null, { style: { focused: { background: "#123456" } } }));
  m.add(textField("B", {}, null, { draw: () => drawn++ }));
  const ctx = ctxFake();
  m.draw(ctx, 1280, 720);
  assert.equal(drawn, 1);
  assert.equal(m.focused.text, "A");
});

test("textField: a prompt that throws at once frees the field for the next press", async () => {
  let n = 0;
  const kino = { app: { prompt: () => { n++; if (n === 1) throw new Error("boom"); return Promise.resolve("ok"); } } };
  const m = menu({ kino });
  const f = m.add(textField("Code"));
  m.draw(ctxFake(), 1280, 720);
  m.handle({ type: "down", key: "ok" });
  m.handle({ type: "down", key: "ok" });
  await tick();
  assert.equal(n, 2);
  assert.equal(f.value, "ok");
});
