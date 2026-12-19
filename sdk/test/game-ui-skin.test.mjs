import test from "node:test";
import assert from "node:assert/strict";
import { menu, button, label, widget, panel } from "../game/ui.mjs";
import { nineSlice, skin } from "../game/skin.mjs";
import * as kit from "../game/index.mjs";

const ctxFake = () => {
  const calls = [];
  const c = { calls, measureText: (s) => ({ width: String(s).length * 10 }) };
  for (const m of ["save", "restore", "translate", "scale", "strokeRect", "drawImage", "beginPath", "rect", "fill", "stroke", "moveTo", "lineTo", "arcTo", "closePath"]) c[m] = (...a) => calls.push([m, ...a]);
  for (const m of ["fillRect", "fillText"]) c[m] = (...a) => calls.push([m, ...a, c.fillStyle]);
  c.createLinearGradient = (...a) => { calls.push(["gradient", ...a]); return { addColorStop: (...s) => calls.push(["stop", ...s]) }; };
  return c;
};
const down = (key) => ({ type: "down", key });
const imgOf = (w, h) => ({ width: w, height: h });
const named = (c, n) => c.calls.filter((x) => x[0] === n);

test("kit exports skin helpers and widget()", () => {
  assert.equal(typeof kit.nineSlice, "function"); assert.equal(typeof kit.skin, "function"); assert.equal(typeof kit.widget, "function");
});

test("per-state style merges base, focused, pressed, disabled in that order", () => {
  const m = menu({ reducedMotion: true });
  const b = m.add(button("A", () => {}, { style: { background: "#111", focused: { background: "#222", color: "#fff" }, pressed: { background: "#333" }, disabled: { color: "#999" } } }));
  const c2 = ctxFake(); m.draw(c2, 800, 600);
  const bg = (c) => named(c, "fillRect")[0][5];
  assert.equal(bg(c2), "#222"); // focused
  assert.equal(named(c2, "fillText")[0][4], "#fff"); // a state's own colour beats onFocus
  m.handle({ type: "hold", x: b.x + 2, y: b.y + 2 });
  const c3 = ctxFake(); m.draw(c3, 800, 600);
  assert.equal(bg(c3), "#333"); // focused then pressed wins
  m.handle({ type: "release", x: -5, y: -5 });
  b.disabled = true;
  const c4 = ctxFake(); m.draw(c4, 800, 600);
  assert.equal(named(c4, "fillText")[0][4], "#999");
  assert.equal(bg(c4), "#111");
});

test("vector keys: radius path, border, shadow, gradient, uppercase, textShadow", () => {
  const m = menu({ reducedMotion: true });
  m.add(button("hi", () => {}, { style: { radius: 8, borderColor: "#f00", borderWidth: 2, shadow: { color: "#000", blur: 6, x: 1, y: 2 }, gradient: ["#a", "#b", 90], uppercase: true, textShadow: { color: "#000", x: 2, y: 2 } } }));
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.ok(named(c, "arcTo").length >= 4 && named(c, "fill").length >= 1 && named(c, "stroke").length >= 1);
  assert.equal(named(c, "gradient").length, 1);
  const texts = named(c, "fillText").map((x) => x[1]);
  assert.deepEqual(texts, ["HI", "HI"]); // shadow + text
});

test("nineSlice stretches centre and edges, corners keep native size", () => {
  const n = nineSlice(imgOf(30, 30), { left: 10, top: 10, right: 10, bottom: 10 });
  const c = ctxFake(); n.draw(c, 0, 0, 90, 90);
  const d = named(c, "drawImage");
  assert.equal(d.length, 9);
  assert.deepEqual(d[0].slice(2), [0, 0, 10, 10, 0, 0, 10, 10]); // top-left corner native
  assert.deepEqual(d[4].slice(2), [10, 10, 10, 10, 10, 10, 70, 70]); // centre stretched 7x
  assert.deepEqual(d[8].slice(2), [20, 20, 10, 10, 80, 80, 10, 10]);
});

test("nineSlice from a sheet frame reads the frame rect", () => {
  const sheet = { image: imgOf(100, 100), frames: [{ x: 50, y: 40, w: 30, h: 30 }] };
  const n = nineSlice({ sheet, frame: 0 }, { left: 10, top: 10, right: 10, bottom: 10 });
  const c = ctxFake(); n.draw(c, 0, 0, 90, 90);
  assert.deepEqual(named(c, "drawImage")[0].slice(2, 6), [50, 40, 10, 10]);
});

test("skin picks the state image; style.skin replaces the vector fill; AnimPlayer advances", () => {
  const normal = imgOf(8, 8), focused = imgOf(9, 9);
  let updated = 0;
  const player = { sheet: { image: imgOf(20, 20), frames: [{ x: 0, y: 0, w: 4, h: 4 }] }, frame: 0, update: (dt) => { updated += dt; } };
  const s = skin({ normal, focused, pressed: player });
  const m = menu({ reducedMotion: true });
  m.add(button("x", () => {}, { style: { skin: s } }));
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.equal(named(c, "fillRect").length, 0);
  assert.equal(named(c, "drawImage")[0][1], focused); // focused by default
  m.update(16); m.update(16);
  assert.equal(updated, 32); // updated once per frame
  const m2 = menu({ reducedMotion: true });
  const b2 = m2.add(button("x", () => {}, { style: { skin: s, focused: {} } }));
  m2.add(button("y", () => {}));
  m2.draw(ctxFake(), 800, 600); m2.handle(down("down"));
  const c2 = ctxFake(); m2.draw(c2, 800, 600);
  assert.equal(named(c2, "drawImage")[0][1], normal); // b2 not focused
  assert.notEqual(m2.focused, b2);
});

test("cursor slides toward the focused widget over slideMs; reducedMotion jumps", () => {
  const cur = imgOf(10, 10);
  const mk = (rm) => { const m = menu({ reducedMotion: rm, cursor: { image: cur, align: "left", slideMs: 100 } }); const a = m.add(button("A", () => {})); const b = m.add(button("B", () => {})); return { m, a, b }; };
  const { m, a, b } = mk(false);
  m.draw(ctxFake(), 800, 600);
  const y0 = m.cursor.y;
  m.handle(down("down")); m.draw(ctxFake(), 800, 600);
  m.update(50);
  assert.ok(m.cursor.y > y0 && m.cursor.y < b.y + b.h / 2 - 5);
  m.update(60);
  assert.equal(m.cursor.y, b.y + b.h / 2 - 5);
  assert.equal(m.cursor.x, b.x - 10);
  const r = mk(true);
  r.m.draw(ctxFake(), 800, 600); r.m.handle(down("down")); r.m.draw(ctxFake(), 800, 600);
  assert.equal(r.m.cursor.y, r.b.y + r.b.h / 2 - 5);
  assert.equal(r.m.focused, r.b); assert.notEqual(r.m.focused, a);
  // the cursor image is drawn, and focusRing:false hides the ring
  const m3 = menu({ reducedMotion: true, focusRing: false, cursor: { image: cur } }); m3.add(button("A", () => {}));
  const c = ctxFake(); m3.draw(c, 800, 600);
  assert.equal(named(c, "strokeRect").length, 0);
  assert.equal(named(c, "drawImage").length, 1);
});

test("sounds: move on focus change, select on activate, error on disabled, back on b", () => {
  const log = []; const audio = { play: (n) => log.push(n) };
  const sounds = { move: "m", select: "s", back: "bk", error: "e" };
  const m = menu({ audio, sounds, reducedMotion: true, onBack: () => {} });
  m.add(button("A", () => {})); const b = m.add(button("B", () => {})); const d = m.add(button("D", () => {}));
  d.disabled = true;
  m.draw(ctxFake(), 800, 600);
  m.handle(down("down")); assert.deepEqual(log, ["m"]);
  m.handle(down("ok")); assert.deepEqual(log, ["m", "s"]);
  m.handle({ type: "tap", x: d.x + 2, y: d.y + 2, source: "touch" }); assert.deepEqual(log, ["m", "s", "e"]);
  m.handle(down("b")); assert.deepEqual(log, ["m", "s", "e", "bk"]);
  assert.equal(m.focused, b);
});

test("a custom draw replaces default rendering and measure replaces size", () => {
  const seen = [];
  const m = menu({ reducedMotion: true });
  const b = m.add(button("A", () => {}, { measure: () => ({ w: 200, h: 50 }), draw: (ctx, w, st) => seen.push([w.type, st.focused]) }));
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.deepEqual(seen, [["button", true]]);
  assert.equal(named(c, "fillRect").length, 0);
  assert.equal(named(c, "fillText").length, 0);
  assert.equal(b.w, 200); assert.equal(b.h, 50);
});

test("widget(): a custom type gets D-pad focus, tap hit-testing and its key handler", () => {
  const keys = []; let pressed = 0;
  const mkW = () => widget({ focusable: true, measure: () => ({ w: 100, h: 40 }), draw: () => {}, handle: (e) => { keys.push(e.key); return e.key === "left"; }, onPress: () => pressed++ });
  const m = menu({ reducedMotion: true });
  const a = m.add(button("A", () => {})), w = m.add(mkW());
  m.draw(ctxFake(), 800, 600);
  m.handle(down("down")); assert.equal(m.focused, w);
  assert.equal(m.handle(down("left")), true); assert.deepEqual(keys, ["left"]);
  m.handle({ type: "tap", x: a.x + 2, y: a.y + 2, source: "touch" }); assert.equal(m.focused, a);
  m.handle({ type: "tap", x: w.x + 2, y: w.y + 2, source: "touch" }); assert.equal(m.focused, w); assert.equal(pressed, 1);
});

test("absolute layout keeps the given positions and sizes", () => {
  const m = menu({ layout: "absolute", reducedMotion: true });
  const a = m.add(button("A", () => {}, { x: 100, y: 50, w: 200, h: 60 }));
  const b = m.add(label("hey", { x: 400, y: 300 }));
  m.draw(ctxFake(), 800, 600);
  assert.deepEqual([a.x, a.y, a.w, a.h], [100, 50, 200, 60]);
  assert.deepEqual([b.x, b.y], [400, 300]);
  const pn = m.add(panel([button("c", () => {})], { x: 10, y: 20, w: 300, h: 200 }));
  m.draw(ctxFake(), 800, 600);
  assert.deepEqual([pn.x, pn.y, pn.w, pn.h], [10, 20, 300, 200]);
  assert.ok(pn.children[0].x >= 10 && pn.children[0].y >= 20);
});

test("a stray release after a new down does not activate", () => {
  let n = 0;
  const m = menu({ reducedMotion: true }); const b = m.add(button("A", () => n++));
  m.draw(ctxFake(), 800, 600);
  m.handle({ type: "hold", x: b.x + 2, y: b.y + 2 });
  m.handle(down("right"));
  m.handle({ type: "release", x: b.x + 2, y: b.y + 2 });
  assert.equal(n, 0);
});

const player = () => { const p = { sheet: { image: imgOf(20, 20), frames: [{ x: 0, y: 0, w: 4, h: 4 }] }, frame: 0, updated: 0, update(dt) { p.updated += dt; } }; return p; };

test("skins on any state (widget or menu level, bare or wrapped) animate once per frame", () => {
  const a = player(), b = player(), c = player();
  const m = menu({ reducedMotion: true, style: { pressed: { skin: c } } });
  m.add(button("x", () => {}, { style: { focused: { skin: a }, disabled: { skin: skin({ normal: imgOf(4, 4), focused: b }) } } }));
  m.add(button("y", () => {}, { style: { focused: { skin: a } } }));
  m.draw(ctxFake(), 800, 600);
  m.update(10); m.update(10);
  assert.equal(a.updated, 20); assert.equal(b.updated, 20); assert.equal(c.updated, 20);
});

test("a bare image as style.skin does not throw and draws", () => {
  const m = menu({ reducedMotion: true }); m.add(button("x", () => {}, { style: { skin: imgOf(8, 8) } }));
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.equal(named(c, "drawImage").length, 1);
});

test("widget state style beats menu state style; menu state beats widget base", () => {
  const m = menu({ reducedMotion: true, style: { focused: { background: "#m", color: "#mc" } } });
  m.add(button("x", () => {}, { style: { background: "#w", focused: { background: "#ws" } } }));
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.equal(named(c, "fillRect")[0][5], "#ws");
  assert.equal(named(c, "fillText")[0][4], "#mc");
});

test("focusRing, focusScale and disabledAlpha are style keys", () => {
  const m = menu({ reducedMotion: false });
  const a = m.add(button("a", () => {}, { style: { focused: { focusRing: false, focusScale: 1.5 }, disabledAlpha: 0.1 } }));
  const d = m.add(button("d", () => {}, { style: { disabledAlpha: 0.1 } })); d.disabled = true;
  m.draw(ctxFake(), 800, 600); m.update(1000);
  const c = ctxFake(); m.draw(c, 800, 600);
  assert.equal(named(c, "strokeRect").length, 0);
  assert.equal(a.scale, 1.5);
  const alphas = []; const c2 = ctxFake(); Object.defineProperty(c2, "globalAlpha", { set: (v) => alphas.push(v), get: () => 1 });
  m.draw(c2, 800, 600);
  assert.ok(alphas.includes(0.1));
});

test("a custom widget receives pointer events in logical coordinates and can drag", () => {
  const got = []; let v = 0;
  const m = menu({ reducedMotion: true, toLogical: (x, y) => ({ x: x / 2, y: y / 2 }) });
  const k = m.add(widget({ focusable: true, measure: () => ({ w: 200, h: 40 }), draw: () => {}, handle: (e) => { if (e.type !== "down") { got.push([e.type, e.x, !!e.pressed]); if (e.type === "move") v = e.x; return true; } return false; } }));
  m.draw(ctxFake(), 800, 600);
  const x0 = k.x + 10, y0 = k.y + 5;
  m.handle({ type: "hold", x: x0 * 2, y: y0 * 2 });
  m.handle({ type: "move", x: (k.x + 100) * 2, y: 9999, pressed: true }); // outside the box, still ours
  m.handle({ type: "release", x: (k.x + 100) * 2, y: 9999 });
  assert.deepEqual(got.map((g) => g[0]), ["hold", "move", "release"]);
  assert.equal(got[1][1], k.x + 100); assert.equal(got[1][2], true); assert.equal(v, k.x + 100);
});

test("move over a disabled widget is not consumed; tap is", () => {
  const m = menu({ reducedMotion: true });
  const a = m.add(button("a", () => {})); a.disabled = true; m.add(button("b", () => {}));
  m.draw(ctxFake(), 800, 600);
  assert.equal(m.handle({ type: "move", x: a.x + 2, y: a.y + 2, source: "mouse" }), false);
  assert.equal(m.handle({ type: "tap", x: a.x + 2, y: a.y + 2, source: "mouse" }), true);
});
