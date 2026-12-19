import test from "node:test";
import assert from "node:assert/strict";
import { dialogue } from "../game/dialogue.mjs";
import { bitmapFont } from "../game/text.mjs";
import * as kit from "../game/index.mjs";

// A fake 2D context: every character 10 px wide; fillText/fillRect calls record the fillStyle of the time.
const ctxFake = () => {
  const calls = [];
  const c = { calls, measureText: (s) => ({ width: String(s).length * 10 }) };
  for (const m of ["save", "restore", "translate", "scale", "strokeRect", "drawImage", "beginPath", "fill", "stroke", "moveTo", "lineTo", "arcTo", "closePath"]) c[m] = (...a) => calls.push([m, ...a]);
  for (const m of ["fillRect", "fillText"]) c[m] = (...a) => calls.push([m, ...a, c.fillStyle]);
  return c;
};
const texts = (c) => c.calls.filter((x) => x[0] === "fillText").map((x) => x[1]);
const down = (key) => ({ type: "down", key });
const flush = () => new Promise((r) => setTimeout(r, 0));

test("it is exported from the kit's index", () => {
  assert.equal(kit.dialogue, dialogue);
});

test("typewriter: speed is characters per second, the hook at most once per update (the newest character)", () => {
  const heard = [];
  const d = dialogue({ speed: 10, w: 400, onChar: (ch, i) => heard.push(ch + i) });
  d.say("", "Hola amigo");
  assert.equal(d.state, "typing");
  d.update(250); // 2.5 characters
  assert.equal(d.shown, "Ho");
  d.update(250);
  assert.equal(d.shown, "Hola ");
  assert.deepEqual(heard, ["o1", "a3"]); // spaces never sound
  d.update(100); // the "a" of "amigo"
  assert.deepEqual(heard, ["o1", "a3", "a5"]);
  d.update(10_000);
  assert.equal(d.shown, "Hola amigo");
  assert.equal(d.state, "waiting");
});

test("OK skips to the end of the page, the next OK closes and resolves say()", async () => {
  const d = dialogue({ speed: 5, w: 400 });
  let done = false;
  d.say("Guardia", "Uno").then(() => { done = true; });
  assert.equal(d.handle(down("ok")), true);
  assert.equal(d.shown, "Uno");
  assert.equal(d.state, "waiting");
  assert.equal(d.handle(down("ok")), true);
  await flush();
  assert.equal(done, true);
  assert.equal(d.open, false);
  assert.equal(d.handle(down("ok")), false); // closed: the game gets its keys back
});

test("while open the box takes every event; a tap or a click skips like OK", () => {
  const d = dialogue({ speed: 5, w: 400 });
  d.say("", "Hola");
  for (const e of [down("left"), down("x"), { type: "move", x: 1, y: 1, pressed: false, source: "mouse" }, { type: "wheel", dy: 3, source: "mouse" }, { type: "swipe", dir: "up", source: "touch" }]) {
    assert.equal(d.handle(e), true, e.type);
  }
  assert.equal(d.shown, "");
  assert.equal(d.handle({ type: "tap", x: 1, y: 1, source: "mouse" }), true);
  assert.equal(d.shown, "Hola");
});

test("the release of a key the box took is the box's, even once that press closed it; other releases stay the game's", () => {
  const d = dialogue({ speed: 1000, w: 400 });
  assert.equal(d.handle({ type: "up", key: "right" }), false);
  d.say("", "Hola");
  assert.equal(d.handle({ type: "up", key: "right" }), false); // pressed before the box opened: the game must see it go up
  d.update(1000);
  assert.equal(d.handle(down("left")), true);
  assert.equal(d.handle({ type: "up", key: "left" }), true);
  assert.equal(d.handle(down("ok")), true); // closes
  assert.equal(d.open, false);
  assert.equal(d.handle({ type: "up", key: "ok" }), true); // its release never reaches the game
  assert.equal(d.handle({ type: "up", key: "ok" }), false);
  assert.equal(d.handle(down("ok")), false);
});

test("reduced motion never sounds the hook", () => {
  const heard = [];
  const d = dialogue({ speed: 10, w: 400, reducedMotion: true, onChar: (ch) => heard.push(ch) });
  d.say("", "Hola");
  d.update(16);
  assert.equal(d.shown, "Hola");
  assert.deepEqual(heard, []);
});

test("the text flows again when the box's width changes, keeping the place", () => {
  const d = dialogue({ speed: 1000, lines: 1, style: { padding: 0, font: "20px sans-serif" } });
  d.say("", "uno dos tres cuatro");
  d.draw(ctxFake(), 2000, 600); // 2000 - 48 wide: one page
  assert.equal(d.pages.length, 1);
  d.update(1000);
  assert.equal(d.state, "waiting");
  d.draw(ctxFake(), 148, 600); // 100 px wide, 10 px per character: one word per line
  assert.ok(d.pages.length > 1);
  assert.equal(d.page, d.pages.length - 1, "a finished last page stays the last page");
  assert.equal(d.shown, d.pages.at(-1).text);
});

test("words wrap to the box and long text splits into pages", () => {
  // No context yet: a CSS font measures ~0.55 em per character (11 px at 20 px); inner width 200 - 2 * 10 = 180 px.
  const d = dialogue({ speed: 1000, w: 200, lines: 2, style: { padding: 10, font: "20px sans-serif" } });
  d.say("", "one two three four five six seven eight nine ten");
  assert.deepEqual(d.pages.map((p) => p.lines), [["one two three", "four five six"], ["seven eight nine", "ten"]]);
  d.update(10_000);
  assert.equal(d.page, 0);
  d.handle(down("ok"));
  assert.equal(d.page, 1);
  assert.equal(d.state, "typing");
});

test("pages can be given by hand, and onPage reports each one", () => {
  const seen = [];
  const d = dialogue({ speed: 1000, w: 400, onPage: (i) => seen.push(i) });
  d.say("", ["Primera", "Segunda"]);
  d.update(1000); d.handle(down("ok"));
  d.update(1000);
  assert.deepEqual(seen, [0, 1]);
  assert.equal(d.shown, "Segunda");
});

test("reduced motion shows the whole page at once", () => {
  const d = dialogue({ speed: 1, w: 400, reducedMotion: true });
  d.say("", "Hola");
  d.update(0);
  assert.equal(d.shown, "Hola");
});

test("draw: the box at the bottom with the speaker's name, the text, and a blinking more mark once complete", () => {
  const d = dialogue({ speed: 1000, style: { background: "#123456", padding: 10 } });
  d.say("Guardia", "Hola");
  const typing = ctxFake();
  d.draw(typing, 800, 600);
  assert.ok(!typing.calls.some((x) => x[0] === "moveTo"), "no more mark while typing");
  d.update(1000);
  const c = ctxFake();
  d.draw(c, 800, 600);
  assert.ok(texts(c).includes("Guardia"));
  assert.ok(texts(c).includes("Hola"));
  const box = c.calls.find((x) => x[0] === "fillRect" && x.at(-1) === "#123456");
  assert.ok(box, "the box uses the style's background");
  assert.ok(box[2] + box[4] <= 600 && box[2] > 300, "anchored to the bottom");
  assert.ok(c.calls.some((x) => x[0] === "moveTo"), "the more mark");
  d.update(400); // blink off
  const off = ctxFake();
  d.draw(off, 800, 600);
  assert.ok(!off.calls.some((x) => x[0] === "moveTo"));
});

test("a skin draws the box instead of the vector fill; a bitmap font draws crisp", () => {
  const drawn = [];
  const frame = { w: 8, h: 8, draw: (ctx, x, y, w, h) => drawn.push([x, y, w, h]) };
  const font = bitmapFont("common lineHeight=10 base=8\nchar id=72 x=0 y=0 width=5 height=8 xoffset=0 yoffset=0 xadvance=6", { width: 64, height: 64 });
  const d = dialogue({ speed: 1000, style: { skin: frame, font } });
  d.say("", "H");
  d.update(1000);
  const c = ctxFake();
  d.draw(c, 800, 600);
  assert.equal(drawn.length, 1);
  assert.equal(c.imageSmoothingEnabled, false);
  assert.ok(c.calls.some((x) => x[0] === "drawImage"), "glyphs drawn from the font's art");
});

test("ask(): thinking while the promise is pending, then the answer types out", async () => {
  let resolve;
  const d = dialogue({ speed: 1000, w: 400 });
  const done = d.ask("Guardia", () => new Promise((r) => { resolve = r; }));
  assert.equal(d.state, "thinking");
  assert.equal(d.handle(down("ok")), true); // swallowed while thinking
  const c = ctxFake();
  d.update(400);
  d.draw(c, 800, 600);
  assert.ok(texts(c).some((s) => /^\.+$/.test(s)), "thinking dots");
  resolve({ text: "Vuelve con la llave." });
  await flush();
  assert.equal(d.state, "typing");
  d.update(10_000); d.handle(down("ok"));
  assert.equal(await done, "Vuelve con la llave.");
});

test("ask(fn) without a speaker; a failed call closes the box and rejects with the call's error", async () => {
  const d = dialogue({ speed: 1000, w: 400 });
  const err = Object.assign(new Error("x"), { code: "provider_missing" });
  await assert.rejects(d.ask(() => Promise.reject(err)), (e) => e.code === "provider_missing");
  assert.equal(d.state, "idle");
});

test("a newer say() replaces a pending ask(): its late answer is not shown", async () => {
  let resolve;
  const d = dialogue({ speed: 1000, w: 400 });
  const asked = d.ask(() => new Promise((r) => { resolve = r; }));
  d.say("", "Otra cosa");
  resolve("tarde");
  assert.equal(await asked, null);
  d.update(1000);
  assert.equal(d.shown, "Otra cosa");
});

// --- choices ---

const chooser = (opts = {}) => {
  const d = dialogue({ speed: 1000, w: 400, ...opts });
  const results = [];
  const p = d.choose("Guardia", "¿Pasas?", ["Sí", "No", "Tal vez"], opts).then((i) => results.push(i));
  return { d, p, results };
};
const ready = (d) => { d.update(1000); d.draw(ctxFake(), 800, 600); };

test("choose(): the options show once the text is complete; keys move and OK confirms once", async () => {
  const { d, p, results } = chooser();
  assert.equal(d.choices, null);
  ready(d);
  assert.equal(d.state, "choosing");
  const c = ctxFake();
  d.draw(c, 800, 600);
  for (const s of ["Sí", "No", "Tal vez"]) assert.ok(texts(c).includes(s));
  assert.equal(d.handle(down("down")), true);
  assert.equal(d.choices.focused.text, "No");
  d.handle(down("ok"));
  d.handle(down("ok")); // already resolved: nothing more
  await p;
  assert.deepEqual(results, [1]);
  assert.equal(d.open, false);
});

test("choose(): OK while the text types finishes it first; the wheel steps through the options", async () => {
  const { d, p, results } = chooser();
  d.handle(down("ok"));
  assert.equal(d.state, "choosing");
  d.draw(ctxFake(), 800, 600);
  d.handle({ type: "wheel", dy: 1 }); d.handle({ type: "wheel", dy: 1 });
  assert.equal(d.choices.focused.text, "Tal vez");
  d.handle({ type: "wheel", dy: -1 });
  d.handle(down("a"));
  await p;
  assert.deepEqual(results, [1]);
});

test("choose(): a tap on an option picks it; the mouse hover focuses it", async () => {
  const { d, p, results } = chooser();
  ready(d);
  const [, no, maybe] = d.choices.items;
  d.handle({ type: "move", x: maybe.x + 2, y: maybe.y + 2, pressed: false, source: "mouse" });
  assert.equal(d.choices.focused, maybe);
  d.handle({ type: "tap", x: no.x + 2, y: no.y + 2, source: "touch" });
  await p;
  assert.deepEqual(results, [1]);
});

test("choose(): Back resolves -1 only with { cancel: true }", async () => {
  const kept = chooser();
  ready(kept.d);
  assert.equal(kept.d.handle(down("b")), true);
  assert.equal(kept.d.state, "choosing");
  const { d, p, results } = chooser({ cancel: true });
  ready(d);
  d.handle(down("b"));
  await p;
  assert.deepEqual(results, [-1]);
});

test("choose() takes 1..6 options; a replaced choose resolves -1", async () => {
  const d = dialogue({ w: 400 });
  assert.throws(() => d.choose("", "x", []), RangeError);
  assert.throws(() => d.choose("", "x", ["1", "2", "3", "4", "5", "6", "7"]), RangeError);
  const p = d.choose("", "x", ["a"]);
  d.say("", "y");
  assert.equal(await p, -1);
});
