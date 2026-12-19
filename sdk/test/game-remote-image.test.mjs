import test from "node:test";
import assert from "node:assert/strict";
import { Sheet, loadAssets } from "../game/index.mjs";

function fake() {
  const asked = [], loaded = [];
  const kino = {
    image: { load: async (url, opts) => { asked.push([url, opts]); return { id: "0123456789abcdef", url: "/_kino/img/0123456789abcdef", width: 8, height: 4 }; } },
    app: { ready: async () => {} },
  };
  const loadImage = async (u) => { loaded.push(u); return { width: 8, height: 4, src: u }; };
  return { kino, asked, loaded, loadImage };
}

test("Sheet.fromImage with { remote } asks Kino for the picture and loads it same-origin", async () => {
  const f = fake();
  const s = await Sheet.fromImage({ remote: "https://cdn.example.com/hero.png", maxBytes: 9000 }, { kino: f.kino, loadImage: f.loadImage, maxTextureSize: 4096 });
  assert.deepEqual(f.asked, [["https://cdn.example.com/hero.png", { maxBytes: 9000 }]]);
  assert.deepEqual(f.loaded, ["/_kino/img/0123456789abcdef"]);
  assert.equal(s.frames[0].w, 8);
  // A plain path is still the plugin's own file, never Kino's loader.
  await Sheet.fromImage("sprites/a.png", { kino: f.kino, loadImage: f.loadImage, maxTextureSize: 4096 });
  assert.equal(f.asked.length, 1);
  assert.equal(f.loaded[1], "sprites/a.png");
});

test("loadAssets takes { remote } images and sheets through kino.image.load", async () => {
  const f = fake();
  const a = await loadAssets(
    { images: { bg: { remote: "https://cdn.example.com/bg.webp" }, own: "bg.png" }, sheets: { hero: { remote: "https://cdn.example.com/h.png" } } },
    null, { kino: f.kino, loadImage: f.loadImage, maxTextureSize: 4096 },
  );
  assert.deepEqual(f.asked.map((x) => x[0]).sort(), ["https://cdn.example.com/bg.webp", "https://cdn.example.com/h.png"]);
  assert.equal(a.images.bg.src, "/_kino/img/0123456789abcdef");
  assert.equal(a.images.own.src, "bg.png");
  assert.equal(a.sheets.hero.frames.length, 1);
});

test("an image object without remote is a clear kit error", async () => {
  const f = fake();
  await assert.rejects(Sheet.fromImage({ url: "x" }, { kino: f.kino, loadImage: f.loadImage }), /file path or \{ remote: url \}/);
  assert.equal(f.asked.length, 0);
});
