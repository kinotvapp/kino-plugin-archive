import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseAtlas, gridFrames, Sheet } from "../game/sprites.mjs";

const fx = (n) => new URL(`./fixtures/game/${n}`, import.meta.url);
const json = (n) => JSON.parse(readFileSync(fx(n), "utf8"));
const loadImage = async () => ({ width: 64, height: 16 });
const loadJson = async (u) => json(u);

test("Aseprite array and hash give the same four frames, durations, tags and hitbox", () => {
  for (const n of ["aseprite-array.json", "aseprite-hash.json"]) {
    const a = parseAtlas(json(n));
    assert.deepEqual(a.frames.map((f) => f.x), [0, 16, 32, 48]);
    assert.deepEqual(a.frames.map((f) => f.durationMs), [100, 100, 200, 100]);
    assert.deepEqual(a.anims.run, { frames: [0, 1, 2, 3], direction: "forward", loop: true });
    assert.equal(a.anims.blink.direction, "pingpong");
    assert.deepEqual(a.slices.hitbox, { x: 3, y: 2, w: 10, h: 13 });
  }
});

test("Piskel MCP export_atlas: frame rects, per-frame durations and tags", () => {
  const a = parseAtlas(json("piskel-atlas.json"));
  assert.deepEqual(a.frames.map((f) => [f.x, f.y, f.w, f.h]), [[0, 0, 16, 16], [16, 0, 16, 16], [0, 16, 16, 16], [16, 16, 16, 16]]);
  assert.deepEqual(a.frames.map((f) => f.durationMs), [100, 100, 200, 100]);
  assert.deepEqual(a.frames.map((f) => [f.sourceW, f.sourceH, f.offX, f.offY, f.rotated]), Array(4).fill([16, 16, 0, 0, false]));
  assert.deepEqual(a.anims.run, { frames: [0, 1, 2, 3], direction: "forward", loop: true });
  assert.deepEqual(a.anims.blink, { frames: [1, 2], direction: "pingpong", loop: true });
});

test("TexturePacker hash: same positions, trimmed offsets, rotated flag, default duration", () => {
  const a = parseAtlas(json("texturepacker-hash.json"));
  assert.deepEqual(a.frames.map((f) => f.x), [0, 16, 32, 48]);
  const t = a.frames[1];
  assert.deepEqual([t.trimmed, t.offX, t.offY, t.w, t.h, t.sourceW, t.sourceH], [true, 2, 1, 12, 14, 16, 16]);
  assert.equal(a.frames[2].rotated, true);
  assert.equal(a.frames[0].rotated, false);
  assert.equal(a.frames[0].durationMs, 100);
  assert.deepEqual(a.anims, {});
});

test("TexturePacker array variant", () => {
  const h = json("texturepacker-hash.json");
  const frames = Object.entries(h.frames).map(([filename, f]) => ({ filename, ...f }));
  assert.deepEqual(parseAtlas({ frames }).frames, parseAtlas(h).frames);
});

test("grid slicing with margin and spacing", () => {
  const f = gridFrames({ imageW: 24, imageH: 10, frameW: 8, frameH: 8, margin: 1, spacing: 2 });
  assert.deepEqual(f.map((r) => [r.x, r.y, r.w, r.h]), [[1, 1, 8, 8], [11, 1, 8, 8]]);
  assert.equal(gridFrames({ imageW: 64, imageH: 16, frameW: 16, frameH: 16 }).length, 4);
});

test("animation order: forward, reverse, pingpong", async () => {
  const s = await Sheet.fromAtlas("sheet.png", "aseprite-hash.json", { loadImage, loadJson });
  const seq = (name) => {
    const p = s.anim(name, { fps: 10, loop: false });
    const out = [p.frame];
    for (let i = 0; i < 10; i++) { p.update(100); if (out.at(-1) !== p.frame) out.push(p.frame); }
    return out;
  };
  assert.deepEqual(seq("run"), [0, 1, 2, 3]);
  assert.deepEqual(seq("blink"), [0, 1, 2, 3, 2, 1]);
  s.define("back", [0, 1, 2, 3], { direction: "reverse" });
  assert.deepEqual(seq("back"), [3, 2, 1, 0]);
});

test("update honours per-frame durations and onEnd fires once for a one-shot", async () => {
  const s = await Sheet.fromAtlas("sheet.png", "aseprite-array.json", { loadImage, loadJson });
  let ends = 0;
  const p = s.anim("run", { loop: false, onEnd: () => ends++ });
  p.update(99); assert.equal(p.frame, 0);
  p.update(1); assert.equal(p.frame, 1);
  p.update(100); assert.equal(p.frame, 2);
  p.update(199); assert.equal(p.frame, 2); // frame 2 lasts 200 ms
  p.update(1); assert.equal(p.frame, 3);
  p.update(100); assert.equal(ends, 1);
  p.update(1000); assert.equal(ends, 1);
  assert.equal(p.frame, 3);
});

test("looping animation wraps and never ends", async () => {
  const s = await Sheet.fromGrid("sheet.png", { frameW: 16, frameH: 16 }, { loadImage });
  s.define("idle", [0, 1], { fps: 10 });
  let ends = 0;
  const p = s.anim("idle", { onEnd: () => ends++ });
  p.update(250);
  assert.equal(p.frame, 0);
  assert.equal(ends, 0);
});

test("hitbox: slice, or the whole frame", async () => {
  const a = await Sheet.fromAtlas("sheet.png", "aseprite-hash.json", { loadImage, loadJson });
  assert.deepEqual(a.hitbox(), { x: 3, y: 2, w: 10, h: 13 });
  const g = await Sheet.fromGrid("sheet.png", { frameW: 16, frameH: 16 }, { loadImage });
  assert.deepEqual(g.hitbox(1), { x: 0, y: 0, w: 16, h: 16 });
});

test("loose frames and single image", async () => {
  const li = async () => ({ width: 16, height: 16 });
  const s = await Sheet.fromFrames(["run_0.png", "run_1.png"], { loadImage: li });
  assert.equal(s.frames.length, 2);
  assert.equal(s.frames[1].img.width, 16);
  assert.equal((await Sheet.fromImage("run_0.png", { loadImage: li })).frames.length, 1);
});

test("a sheet over the max texture size is refused", async () => {
  await assert.rejects(
    Sheet.fromImage("big.png", { loadImage: async () => ({ width: 5000, height: 100 }) }),
    { message: "sprite sheet too large: 5000x100" },
  );
  await assert.rejects(
    Sheet.fromGrid("big.png", { frameW: 8, frameH: 8 }, { loadImage: async () => ({ width: 300, height: 10 }), maxTextureSize: 256 }),
    { message: "sprite sheet too large: 300x10" },
  );
});

test("draw: rotated frame turns -90 degrees, trimmed frame is offset, flip mirrors", async () => {
  const calls = [];
  const ctx = new Proxy({ globalAlpha: 1 }, { get: (t, k) => (k in t ? t[k] : (...a) => calls.push([k, ...a])), set: (t, k, v) => ((t[k] = v), true) });
  const s = await Sheet.fromAtlas("sheet.png", "texturepacker-hash.json", { loadImage, loadJson });
  s.define("all", [0, 1, 2, 3], { fps: 10 });
  const p = s.anim("all");
  p.update(100); p.draw(ctx, 50, 60, { flipX: true, scale: 2 });
  assert.deepEqual(calls.find((c) => c[0] === "scale"), ["scale", -2, 2]);
  assert.deepEqual(calls.find((c) => c[0] === "drawImage").slice(2), [16, 0, 12, 14, 2, 1, 12, 14]);
  calls.length = 0;
  p.update(100); p.draw(ctx, 0, 0);
  assert.deepEqual(calls.find((c) => c[0] === "rotate"), ["rotate", -Math.PI / 2]);
  assert.throws(() => s.anim("nope"), /unknown animation: nope/);
});
