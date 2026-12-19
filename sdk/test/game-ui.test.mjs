import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { menu, button, toggle, slider, choice, label, dialog, bar, counter, panel } from "../game/ui.mjs";
import { bitmapFont, drawText, measure, t, kinoTheme } from "../game/text.mjs";
import * as kit from "../game/index.mjs";

const fx = (n) => readFileSync(new URL(`./fixtures/game/${n}`, import.meta.url), "utf8");
const img = { width: 16, height: 16 };
const ctxFake = () => {
  const calls = [];
  const c = { calls, measureText: (s) => ({ width: String(s).length * 10 }) };
  for (const m of ["save", "restore", "translate", "scale", "strokeRect", "drawImage", "beginPath", "rect", "fill", "stroke"]) c[m] = (...a) => calls.push([m, ...a]);
  for (const m of ["fillRect", "fillText"]) c[m] = (...a) => calls.push([m, ...a, c.fillStyle]); // last element = fillStyle at the time
  return c;
};
const down = (key) => ({ type: "down", key });
const nine = () => { const n = []; const m = menu({ layout: "column" }); const bs = [1, 2, 3].map((i) => button("B" + i, () => n.push(i))); bs.forEach((b) => m.add(b)); return { m, bs, n }; };

test("column of 3 buttons: down wraps 1>2>3>1, ok fires the focused button once", () => {
  const { m, bs, n } = nine();
  m.draw(ctxFake(), 1920, 1080);
  assert.equal(m.focused, bs[0]);
  for (const i of [1, 2, 0]) { assert.equal(m.handle(down("down")), true); assert.equal(m.focused, bs[i]); }
  m.handle(down("up")); assert.equal(m.focused, bs[2]);
  m.handle(down("ok")); assert.deepEqual(n, [3]);
  m.handle({ type: "up", key: "ok" }); assert.deepEqual(n, [3]);
});

test("grid 3x2: right/down move to the geometric neighbour, right wraps along the row", () => {
  const m = menu({ layout: "grid", columns: 3 });
  const bs = "abcdef".split("").map((l) => m.add(button(l, () => {})));
  m.draw(ctxFake(), 1920, 1080);
  m.handle(down("right")); assert.equal(m.focused, bs[1]);
  m.handle(down("down")); assert.equal(m.focused, bs[4]);
  m.handle(down("right")); assert.equal(m.focused, bs[5]);
  m.handle(down("right")); assert.equal(m.focused, bs[3]); // wrapped within the bottom row
  m.handle(down("up")); assert.equal(m.focused, bs[0]);
});

test("a disabled button is skipped", () => {
  const { m, bs } = nine();
  bs[1].disabled = true;
  m.draw(ctxFake(), 1920, 1080);
  m.handle(down("down")); assert.equal(m.focused, bs[2]);
});

test("slider: right adds step and clamps at max; left subtracts; drag sets from x", () => {
  const got = [];
  const m = menu({ layout: "column" });
  const s = m.add(slider("Vol", { min: 0, max: 10, step: 4, value: 5 }, (v) => got.push(v)));
  m.draw(ctxFake(), 1920, 1080);
  m.handle(down("right")); m.handle(down("right"));
  assert.deepEqual(got, [9, 10]); assert.equal(s.value, 10);
  m.handle(down("left")); assert.equal(s.value, 6);
  m.handle({ type: "tap", x: s.x, y: s.y + s.h / 2, source: "mouse" });
  assert.equal(s.value, 0);
});

test("choice cycles with left/right and wraps", () => {
  const got = [];
  const m = menu({ layout: "column" });
  const c = m.add(choice("Lang", ["a", "b", "c"], 2, (i, v) => got.push([i, v])));
  m.draw(ctxFake(), 1920, 1080);
  m.handle(down("right")); assert.equal(c.index, 0);
  m.handle(down("left")); assert.equal(c.index, 2);
  assert.deepEqual(got, [[0, "a"], [2, "c"]]);
});

test("toggle flips on ok", () => {
  const got = [];
  const m = menu({});
  const tg = m.add(toggle("Sound", true, (v) => got.push(v)));
  m.draw(ctxFake(), 800, 600);
  m.handle(down("ok")); assert.deepEqual(got, [false]); assert.equal(tg.value, false);
});

test("dialog traps focus until closed; b closes it", () => {
  const { m, bs } = nine();
  m.draw(ctxFake(), 1920, 1080);
  const log = [];
  const d = dialog("Sure?", [{ label: "Yes", onPress: () => log.push("yes") }, { label: "No", onPress: () => log.push("no") }]);
  m.open(d);
  m.draw(ctxFake(), 1920, 1080);
  assert.notEqual(m.focused, bs[0]);
  for (let i = 0; i < 6; i++) { m.handle(down("down")); m.handle(down("right")); assert.ok(!bs.includes(m.focused)); }
  m.handle({ type: "tap", x: bs[0].x + 2, y: bs[0].y + 2, source: "touch" }); // outside the dialog: swallowed
  assert.equal(m.modal, d);
  m.handle(down("b")); assert.equal(m.modal, null);
  assert.equal(m.focused, bs[0]);
  m.open(d); m.draw(ctxFake(), 1920, 1080); m.handle(down("ok")); // first button
  assert.deepEqual(log, ["yes"]); assert.equal(m.modal, null);
});

test("b calls onBack", () => {
  let n = 0; const m = menu({ onBack: () => n++ }); m.add(button("x", () => {}));
  assert.equal(m.handle(down("b")), true); assert.equal(n, 1);
});

test("tap hit-tests the right widget (through toLogical) and activates it", () => {
  const { m, bs, n } = nine();
  m.toLogical = (x, y) => ({ x: x * 2, y: y * 2 });
  m.draw(ctxFake(), 1920, 1080);
  const b = bs[2];
  assert.equal(m.handle({ type: "tap", x: (b.x + 5) / 2, y: (b.y + 5) / 2, source: "touch" }), true);
  assert.deepEqual(n, [3]); assert.equal(m.focused, b);
  assert.equal(m.handle({ type: "tap", x: -5, y: -5, source: "touch" }), false);
});

test("mouse move over a button focuses it", () => {
  const { m, bs } = nine();
  m.draw(ctxFake(), 1920, 1080);
  m.handle({ type: "move", x: bs[1].x + 3, y: bs[1].y + 3, pressed: false, source: "mouse" });
  assert.equal(m.focused, bs[1]);
});

test("layout re-anchors from 1920x1080 to 1080x1920, nothing off-screen", () => {
  const m = menu({ layout: "column", anchor: "bottom", padding: 24 });
  const bs = [1, 2, 3].map(() => m.add(button("Play now", () => {})));
  m.draw(ctxFake(), 1920, 1080);
  const a = bs.map((b) => [b.x, b.y]);
  m.draw(ctxFake(), 1080, 1920);
  const b = bs.map((x) => [x.x, x.y]);
  assert.notDeepEqual(a, b);
  for (const [vw, vh] of [[1920, 1080], [1080, 1920]]) {
    m.draw(ctxFake(), vw, vh);
    for (const w of bs) assert.ok(w.x >= 0 && w.y >= 0 && w.x + w.w <= vw && w.y + w.h <= vh);
  }
  assert.ok(bs[2].y + bs[2].h > 1920 - 100); // bottom anchored
});

test("focus scale animates to 1.06 over 120 ms, not under reducedMotion", () => {
  const { m, bs } = nine();
  m.draw(ctxFake(), 1920, 1080);
  m.update(60); assert.ok(bs[0].scale > 1 && bs[0].scale < 1.06);
  m.update(200); assert.ok(Math.abs(bs[0].scale - 1.06) < 1e-9);
  const r = menu({ reducedMotion: true }); const b = r.add(button("x", () => {}));
  r.draw(ctxFake(), 800, 600); r.update(200); assert.equal(b.scale, 1);
});

test("draw paints visible widgets and a focus ring, skips invisible ones", () => {
  const { m, bs } = nine();
  bs[1].visible = false;
  const c = ctxFake(); m.draw(c, 1920, 1080);
  assert.equal(c.calls.filter((x) => x[0] === "fillText").length, 2);
  assert.ok(c.calls.some((x) => x[0] === "strokeRect"));
});

test("label, bar, counter and panel lay out and draw", () => {
  const m = menu({ layout: "column" });
  m.add(panel([label("Hi"), bar({ value: 3, max: 10 }), counter({ icon: img, value: 7 })], { title: "T" }));
  const b = m.add(button("go", () => {}));
  const c = ctxFake(); m.draw(c, 1920, 1080);
  assert.equal(m.focused, b); // only interactive widgets take focus
  assert.ok(c.calls.some((x) => x[0] === "drawImage"));
  assert.ok(c.calls.some((x) => x[0] === "fillText" && x[1] === "7"));
});

test("BMFont text, XML and JSON parse to the same glyph metrics", () => {
  const [a, b, c] = [fx("font.fnt"), fx("font.xml"), JSON.parse(fx("font.json"))].map((s) => bitmapFont(s, img));
  assert.deepEqual(b.glyphs, a.glyphs); assert.deepEqual(c.glyphs, a.glyphs);
  assert.deepEqual(b.kerning, a.kerning); assert.deepEqual(c.kerning, a.kerning);
  assert.equal(a.lineHeight, 10); assert.equal(c.lineHeight, 10);
  assert.deepEqual(a.glyphs[86], { x: 6, y: 0, w: 5, h: 7, xo: 1, yo: 1, xa: 6 });
  assert.equal(a.kerning["65,86"], -2);
  assert.equal(bitmapFont(fx("font.json"), img).glyphs[65].xa, 6);
});

test("drawText applies a kerning pair with a bitmap font", () => {
  const f = bitmapFont(fx("font.fnt"), img);
  const c = ctxFake();
  drawText(c, f, "AV", 100, 50);
  const d = c.calls.filter((x) => x[0] === "drawImage");
  assert.deepEqual(d[0], ["drawImage", img, 0, 0, 5, 7, 100, 51, 5, 7]);
  assert.deepEqual(d[1], ["drawImage", img, 6, 0, 5, 7, 100 + 6 - 2 + 1, 51, 5, 7]);
  assert.equal(measure(f, "AV").width, 6 - 2 + 6);
});

test("drawText wraps at maxWidth, honours align and newline", () => {
  const f = bitmapFont(fx("font.fnt"), img);
  const m = measure(f, "AA AA AA", { maxWidth: 20 });
  assert.deepEqual(m.lines, ["AA", "AA", "AA"]); assert.equal(m.height, 30);
  assert.deepEqual(measure(f, "A\nA").lines, ["A", "A"]);
  const c = ctxFake();
  drawText(c, "20px sans", "aaaa bbbb", 0, 0, { maxWidth: 50 });
  assert.deepEqual(c.calls.filter((x) => x[0] === "fillText").map((x) => x[1]), ["aaaa", "bbbb"]);
  const r = ctxFake(); drawText(r, "20px sans", "ab", 100, 0, { align: "right" });
  assert.equal(r.calls.find((x) => x[0] === "fillText")[2], 80);
  const mid = ctxFake(); drawText(mid, "20px sans", "ab", 100, 0, { align: "center" });
  assert.equal(mid.calls.find((x) => x[0] === "fillText")[2], 90);
});

test("t() picks the language, falls back to en then the first value", () => {
  assert.equal(t({ es: "Jugar", en: "Play" }, "es"), "Jugar");
  assert.equal(t({ es: "Jugar", en: "Play" }, "fr"), "Play");
  assert.equal(t({ es: "Jugar" }, "fr"), "Jugar");
  assert.equal(t({ es: "Jugar", en: "Play" }, undefined, { device: { lang: "es" } }), "Jugar");
});

test("kinoTheme maps #AARRGGBB tokens to rgba() styles", () => {
  const s = kinoTheme({ accent: "#FF112233", textPrimary: "#80FFFFFF", surface: "#FF000000", focus: "#FFFFD24A", onFocus: "#FF000000" });
  assert.equal(s.accent, "rgba(17,34,51,1)");
  assert.equal(s.color, "rgba(255,255,255,0.502)");
  assert.equal(s.focusColor, "rgba(255,210,74,1)");
  assert.equal(s.background, "rgba(0,0,0,1)");
});

test("index re-exports the UI kit", () => {
  assert.equal(typeof kit.menu, "function"); assert.equal(typeof kit.drawText, "function"); assert.equal(typeof kit.t, "function");
});

const inside = (ws, vw, vh) => ws.every((w) => w.x >= 0 && w.y >= 0 && w.x + w.w <= vw && w.y + w.h <= vh);
const big = { font: "60px sans-serif" };

test("a 5-button row and a 3-column grid re-flow to stay inside a portrait view", () => {
  for (const [layout, columns] of [["row"], ["grid", 3]]) {
    const m = menu({ layout, columns, style: big });
    const bs = [1, 2, 3, 4, 5].map((i) => m.add(button("Option " + i, () => {})));
    m.draw(ctxFake(), 1080, 1920);
    assert.ok(inside(bs, 1080, 1920), layout);
    m.draw(ctxFake(), 1920, 1080);
    assert.ok(inside(bs, 1920, 1080), layout);
  }
});

test("a 20-item column taller than the view scrolls to keep the focused item visible; wheel scrolls too", () => {
  const m = menu({ layout: "column" });
  const bs = Array.from({ length: 20 }, (_, i) => m.add(button("Item " + i, () => {})));
  m.draw(ctxFake(), 1920, 1080);
  assert.ok(bs[0].y >= 0);
  m.handle(down("up")); // wraps to the last item
  m.draw(ctxFake(), 1920, 1080);
  assert.equal(m.focused, bs[19]);
  assert.ok(bs[19].y >= 0 && bs[19].y + bs[19].h <= 1080);
  const before = m.scroll;
  assert.equal(m.handle({ type: "wheel", dy: -100, source: "mouse" }), true);
  m.draw(ctxFake(), 1920, 1080);
  assert.equal(m.scroll, before - 100);
});

test("layout measures with the draw() context", () => {
  const m = menu({});
  const b = m.add(button("abcd", () => {}));
  m.draw(ctxFake(), 800, 600); // measureText gives 10 per char, the estimate would give 61.6
  assert.equal(b.w, 4 * 10 + 24);
});

test("kinoTheme focus/onFocus reach the focused widget's fill and text", () => {
  const m = menu({ style: kinoTheme({ accent: "#FF0000FF", onAccent: "#FF000000", focus: "#FF112233", onFocus: "#FFEEEEEE", surface: "#FF000000", textPrimary: "#FFFFFFFF" }) });
  m.add(button("a", () => {})); m.add(button("b", () => {}));
  const c = ctxFake(); m.draw(c, 800, 600);
  const fills = c.calls.filter((x) => x[0] === "fillRect").map((x) => x.at(-1));
  assert.deepEqual(fills, ["rgba(17,34,51,1)", "rgba(0,0,0,1)"]);
  const texts = c.calls.filter((x) => x[0] === "fillText").map((x) => x.at(-1));
  assert.deepEqual(texts, ["rgba(238,238,238,1)", "rgba(255,255,255,1)"]);
});

test("a slow press (hold then release on the same widget) activates once; release elsewhere does not", () => {
  const { m, bs, n } = nine();
  m.draw(ctxFake(), 1920, 1080);
  const at = (b) => ({ x: b.x + 3, y: b.y + 3, source: "touch" });
  m.handle({ type: "hold", ...at(bs[1]) }); assert.deepEqual(n, []);
  m.handle({ type: "release", ...at(bs[1]) }); assert.deepEqual(n, [2]);
  m.handle({ type: "hold", ...at(bs[1]) }); m.handle({ type: "release", ...at(bs[2]) });
  assert.deepEqual(n, [2]);
});

test("t() matches the primary subtag", () => {
  assert.equal(t({ es: "Jugar", en: "Play" }, "es-419"), "Jugar");
  assert.equal(t({ es: "Jugar", en: "Play" }, "pt_BR"), "Play");
});

test("small edge cases: slider decimals, drag cleared, empty choice, kinoTheme(null)", () => {
  const m = menu({});
  const s = m.add(slider("v", { min: 0, max: 1, step: 0.1, value: 0 }, () => {}));
  m.add(choice("c", [], 0, () => assert.fail("no options")));
  m.draw(ctxFake(), 800, 600);
  for (let i = 0; i < 3; i++) m.handle(down("right"));
  assert.equal(s.value, 0.3);
  m.handle({ type: "hold", x: s.x + 50, y: s.y + 5, source: "mouse" });
  m.handle({ type: "move", x: s.x + 10, y: s.y + 5, pressed: false, source: "mouse" });
  const v = s.value;
  m.handle({ type: "move", x: s.x + 200, y: s.y + 5, pressed: true, source: "mouse" }); // not dragging any more
  assert.equal(s.value, v);
  m.handle(down("down")); m.handle(down("right")); m.handle(down("ok"));
  m.draw(ctxFake(), 800, 600);
  assert.deepEqual(kinoTheme(null), {});
});
