import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { loadTiled, world as mkWorld, physics as mkPhysics } from "../game/index.mjs";

const dir = new URL("./fixtures/game/tiled/", import.meta.url);
const files = (extra = {}) => ({
  loadJson: async (u) => extra[u] ?? JSON.parse(fs.readFileSync(new URL(u.replace("/lvl/", ""), dir), "utf8")),
  loadImage: async (u) => ({ src: u, width: 64, height: 32 }),
});
const inflate = async (b, c) => new Uint8Array(c === "zlib" ? zlib.inflateSync(b) : zlib.gunzipSync(b));
const ctxFake = () => {
  const calls = [];
  const c = { calls, globalAlpha: 1, save() { calls.push(["save"]); }, restore() {}, translate(...a) { calls.push(["translate", ...a]); },
    transform(...a) { calls.push(["transform", ...a]); }, rotate(a) { calls.push(["rotate", a]); }, scale(...a) { calls.push(["scale", ...a]); }, drawImage(...a) { calls.push(["img", ...a.slice(1)]); } };
  return c;
};

test("CSV map: layers, gids, flip flags, properties and tile properties", async () => {
  const m = await loadTiled("/lvl/main.tmj", files());
  assert.deepEqual(m.layers.map((l) => l.name), ["ground", "things", "bg", "grp/inner"]);
  assert.equal(m.properties.title, "L1");
  assert.equal(m.cols, 4); assert.equal(m.rows, 3);
  assert.equal(m.tileAt("ground", 0, 0), null);
  const brick = m.tileAt("ground", 0, 2);
  assert.equal(brick.id, 0); assert.equal(brick.properties.solid, true); assert.equal(brick.properties.kind, "brick");
  const f = m.tileAt(0, 2, 1);
  assert.equal(f.id, 1); assert.equal(f.flipH, true); assert.equal(f.flipV, false); assert.equal(f.flipD, false);
  assert.equal(m.tileAt("ground", 9, 9), null);
  const inner = m.layers[3];
  assert.equal(inner.offsetx, 8); assert.equal(inner.opacity, 0.25);
});

test("base64 with zlib, gzip and no compression (injected inflate and default DecompressionStream)", async () => {
  for (const f of ["b64-zlib", "b64-gzip", "b64-raw"]) {
    for (const opt of [{ inflate }, {}]) {
      const m = await loadTiled(`/lvl/${f}.tmj`, { ...files(), ...opt });
      assert.deepEqual([...m.layers[0].data], [1, 2, 3, 0], f);
    }
  }
});

test("collisions from tile and layer properties, per-tile shapes, one-way", async () => {
  const w = mkWorld({}); const p = mkPhysics(w);
  await loadTiled("/lvl/main.tmj", { ...files(), world: w, physics: p });
  assert.equal(w.at(8, 34).length, 1);              // brick (0,2): solid property
  assert.equal(w.at(56, 34).length, 1);             // brick (3,2)
  assert.equal(w.at(24, 34).length, 1);             // one-way cell (1,2)
  assert.equal(w.at(33, 33).length, 0);             // shape tile (2,2): its corner is empty
  assert.equal(w.at(40, 44).length, 1);             // ...but the collision rect (4,8,8,8) is there
  const one = w.colliders().find((e) => e.oneWay === "up" && e.collider.type === "tiles");
  assert.ok(one.collider.solid(1, 2) && !one.collider.solid(0, 2));
  const main = w.colliders().find((e) => e.collider.type === "tiles" && !e.oneWay);
  assert.ok(main.collider.solid(0, 2) && !main.collider.solid(1, 2));
});

test("slope tiles: flipped H turns / into \\ and a body stands on it", async () => {
  const w = mkWorld({}); const p = mkPhysics(w);
  await loadTiled("/lvl/main.tmj", { ...files(), world: w, physics: p });
  const main = w.colliders().find((e) => e.collider.type === "tiles" && !e.oneWay);
  assert.equal(main.collider.slope(2, 1), "\\");
  assert.equal(main.collider.slope(0, 0), null);
  const b = w.add({ x: 32 + 3, y: 0, w: 4, h: 6, vx: 0, vy: 0, collider: { type: "box", w: 4, h: 6, offX: 0, offY: 0 }, group: "player", collidesWith: ["solid"], solid: true, body: { type: "dynamic" } });
  for (let i = 0; i < 90; i++) p.step(1000 / 60);
  assert.equal(b.contacts.ground, true);
  assert.ok(b.y + 6 < 2 * 16 + 1 && b.y + 6 > 16, String(b.y + 6)); // standing on the slope in row 1, not falling to row 2
});

test("animated tile advances with update(dt)", async () => {
  const m = await loadTiled("/lvl/main.tmj", files());
  assert.equal(m.tileAt("ground", 0, 1).frame, 4);
  m.update(99); assert.equal(m.tileAt("ground", 0, 1).frame, 4);
  m.update(2); assert.equal(m.tileAt("ground", 0, 1).frame, 5);
  m.update(200); assert.equal(m.tileAt("ground", 0, 1).frame, 4);
});

test("objects: shapes, tile objects, class, properties, onObject factory", async () => {
  const seen = [];
  const w = mkWorld({});
  const m = await loadTiled("/lvl/main.tmj", { ...files(), world: w, onObject: (type, o) => { seen.push(type); if (type === "spawn") return { x: o.x, y: o.y, w: o.w, h: o.h, tag: "spawn" }; } });
  assert.deepEqual(m.objects.map((o) => o.name), ["start", "coin", "p", "poly", "wall"]);
  const [start, coin, pt, poly] = m.objects;
  assert.equal(start.type, "spawn"); assert.equal(start.properties.hp, 3);
  assert.equal(coin.type, "pickup"); assert.equal(coin.gid, 1); assert.equal(coin.y, 16); // tile object y is its bottom
  assert.equal(pt.point, true);
  assert.deepEqual(poly.polygon[2], { x: 5, y: 8 });
  assert.deepEqual(seen, ["spawn", "pickup", "marker", "zone", ""]);
  assert.ok(w.colliders().some((e) => e.tag === undefined && e.collider.type === "box" && e.x === 0 && e.y === 40)); // solid property -> static wall
  assert.equal(start.entity.tag, "spawn");
});

test("draw: culls tile layers to the view and applies flips", async () => {
  const m = await loadTiled("/lvl/main.tmj", files());
  const tileImgs = (c) => c.calls.filter((k) => k[0] === "img" && k.length === 9);
  const none = ctxFake(); m.draw(none, { x: 0, y: 0, w: 32, h: 16 }); // row 0 is empty, only the inner tile and the coin object show
  assert.equal(tileImgs(none).length, 2);
  const all = ctxFake(); m.draw(all, { x: 0, y: 0, w: 64, h: 48 });
  assert.equal(tileImgs(all).length, 6 + 1 + 1); // 6 ground tiles + the grouped inner tile + the coin
  assert.ok(all.calls.some((c) => c[0] === "transform" && c[1] === -1 && c[5] === 16)); // H flip: a=-1, e=width
});

test("infinite maps with chunks and unsupported orientations", async () => {
  const inf = { type: "map", orientation: "orthogonal", infinite: true, width: 0, height: 0, tilewidth: 8, tileheight: 8,
    tilesets: [{ firstgid: 1, name: "e", tilewidth: 8, tileheight: 8, columns: 2, tilecount: 4, image: "e.png", imagewidth: 16, imageheight: 16 }],
    layers: [{ id: 1, name: "l", type: "tilelayer", width: 4, height: 2, startx: -2, starty: 0, chunks: [
      { x: -2, y: 0, width: 2, height: 2, data: [1, 0, 0, 2] }, { x: 0, y: 0, width: 2, height: 2, data: [0, 3, 4, 0] }] }] };
  const m = await loadTiled("/lvl/inf.tmj", files({ "/lvl/inf.tmj": inf }));
  assert.equal(m.cols, 4); assert.equal(m.tileAt("l", -2, 0).id, 0); assert.equal(m.tileAt("l", 1, 0).id, 2); assert.equal(m.tileAt("l", -1, 1).id, 1);
  await assert.rejects(loadTiled("/lvl/iso.tmj", files({ "/lvl/iso.tmj": { ...inf, infinite: false, orientation: "isometric" } })), /orientation/);
});

// Inline maps: 8px tiles, one 2x2 tileset (gids 1..4) unless tilesets are given.
const ts1 = { firstgid: 1, name: "a", tilewidth: 8, tileheight: 8, columns: 2, tilecount: 4, image: "a.png", imagewidth: 16, imageheight: 16 };
const inline = (layers, extra = {}) => ({ type: "map", orientation: "orthogonal", infinite: false, width: 2, height: 2, tilewidth: 8, tileheight: 8, tilesets: [ts1], layers, ...extra });
const tl = (data, o = {}) => ({ id: 1, name: "l", type: "tilelayer", width: 2, height: 2, data, ...o });
const load = (map, opts = {}) => loadTiled("/lvl/m.tmj", { ...files({ "/lvl/m.tmj": map }), ...opts });
const dests = (c) => c.calls.filter((k) => k[0] === "img" && k.length === 9).map((k) => [k[5], k[6]]);

test("draw uses the layer and group offsets; negative chunks align with colliders and the cull window", async () => {
  const m = await loadTiled("/lvl/main.tmj", files());
  const c = ctxFake(); m.draw(c, { x: 0, y: 0, w: 64, h: 48 });
  assert.ok(c.calls.some((k) => k[0] === "img" && k.length === 9 && k[5] === 8 && k[6] === 0), "grp/inner tile at x = 8 (group offset)");
  const inf = { ...inline([]), infinite: true, layers: [{ id: 1, name: "l", type: "tilelayer", width: 4, height: 2, startx: -2, starty: 0, chunks: [
    { x: -2, y: 0, width: 2, height: 2, data: [1, 0, 0, 2] }, { x: 0, y: 0, width: 2, height: 2, data: [0, 3, 4, 0] }] }] };
  const w = mkWorld({}); const mi = await load(inf, { world: w });
  const all = ctxFake(); mi.draw(all, { x: -16, y: 0, w: 32, h: 16 });
  assert.deepEqual(dests(all).sort((a, b) => a[0] - b[0] || a[1] - b[1]), [[-16, 0], [-8, 8], [0, 8], [8, 0]]);
  const cut = ctxFake(); mi.draw(cut, { x: -16, y: 0, w: 8, h: 8 });
  assert.deepEqual(dests(cut), [[-16, 0]]);
});

test("flip flags V, D, D+H produce the right transforms", async () => {
  const m = await load(inline([tl([0x40000001, 0x20000001, 0xA0000001, 0xE0000001])]));
  const c = ctxFake(); m.draw(c, { x: 0, y: 0, w: 16, h: 16 });
  const t = c.calls.filter((k) => k[0] === "transform").map((k) => k.slice(1).map((v) => v + 0));
  assert.deepEqual(t, [[1, 0, 0, -1, 0, 8], [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, 8, 0], [0, -1, -1, 0, 8, 8]]);
  const m2 = await load(inline([tl([0xE0000001, 0, 0, 0])]));
  const t2 = m2.tileAt("l", 0, 0);
  assert.ok(t2.flipH && t2.flipV && t2.flipD);
  assert.deepEqual([...m2.layers[0].data].map((v) => v >>> 0)[0], 0xE0000001);
});

test("several tilesets resolve by firstgid", async () => {
  const ts2 = { ...ts1, firstgid: 5, name: "b", image: "b.png" };
  const m = await load(inline([tl([1, 4, 5, 8])], { tilesets: [ts2, ts1] })); // out of order on purpose
  assert.equal(m.tileAt("l", 1, 0).tileset.name, "a"); assert.equal(m.tileAt("l", 0, 1).tileset.name, "b");
  assert.equal(m.tileAt("l", 1, 1).id, 3);
  const c = ctxFake();
  const imgs = []; const orig = c.drawImage; c.drawImage = (i, ...a) => { imgs.push(i.src); orig(i, ...a); };
  m.draw(c, { x: 0, y: 0, w: 16, h: 16 });
  assert.deepEqual(imgs, ["/lvl/a.png", "/lvl/a.png", "/lvl/b.png", "/lvl/b.png"]);
});

test("rigid option adds each solid tile collider via fromTiles; arcade colliders still exist", async () => {
  const calls = []; const rigid = { fromTiles: (g, o) => { calls.push([g.type, o]); return { fake: true }; } };
  const ts = { ...ts1, tiles: [{ id: 0, properties: [{ name: "solid", type: "bool", value: true }] }] };
  const w = mkWorld({});
  const m = await load(inline([tl([1, 0, 0, 1], { offsetx: 4 })], { tilesets: [ts] }), { world: w, rigid });
  assert.deepEqual(calls, [["tiles", { x: 4, y: 0 }]]);
  assert.equal(m.bodies.length, 1);
  assert.equal(w.at(5, 1).length, 1);
});

test("non-square tiles warn; flipped slopes and XML / old tileset formats are rejected clearly", async () => {
  const warns = []; const orig = console.warn; console.warn = (m) => warns.push(m);
  try { await load(inline([], { tileheight: 16 })); } finally { console.warn = orig; }
  assert.equal(warns.length, 1); assert.match(warns[0], /non-square/);
  const slope = { ...ts1, tiles: [{ id: 0, properties: [{ name: "slope", type: "string", value: "/" }] }] };
  await assert.rejects(load(inline([tl([0x40000001, 0, 0, 0])], { tilesets: [slope] })), /slope tiles cannot be flipped/);
  await load(inline([tl([0x80000001, 0, 0, 0])], { tilesets: [slope] })); // H is fine
  await assert.rejects(loadTiled("/lvl/a.tmx", files()), /XML/);
  await assert.rejects(load("<map/>"), /XML/);
  await assert.rejects(load(inline([], { tilesets: [{ ...ts1, tiles: { 0: { type: "x" } } }] })), /old tileset format/);
});

test("colour and file properties are converted; duplicate layer names and pre-declared world layers", async () => {
  const m = await load(inline([tl([0, 0, 0, 0]), tl([0, 0, 0, 0])], { properties: [
    { name: "c", type: "color", value: "#80ff0000" }, { name: "c2", type: "color", value: "#00ff00" }, { name: "f", type: "file", value: "../x/a.png" }] }));
  assert.equal(m.properties.c, "rgba(255,0,0,0.502)"); assert.equal(m.properties.c2, "rgba(0,255,0,1)"); assert.equal(m.properties.f, "/x/a.png");
  assert.deepEqual(m.layers.map((l) => l.name), ["l", "l#2"]);
  const w = mkWorld({ layers: [{ name: "x", order: 5, parallax: 0.3 }] });
  const l = w.addLayer({ name: "x", order: 9, parallax: 1, alpha: 0.5 });
  assert.equal(l.order, 5); assert.equal(l.parallax, 0.3); assert.equal(l.alpha, 0.5);
});

test("tile objects scale and rotate, hidden ones are not drawn, onObject map ignores inherited keys", async () => {
  const objs = [
    { id: 1, name: "a", type: "", x: 0, y: 16, width: 16, height: 16, gid: 1, rotation: 90 },
    { id: 2, name: "b", type: "constructor", x: 0, y: 8, width: 8, height: 8, gid: 1, visible: false },
  ];
  const w = mkWorld({});
  const m = await load(inline([{ id: 2, name: "o", type: "objectgroup", objects: objs }]), { world: w, onObject: { spawn: () => ({}) } });
  assert.equal(m.objects[1].entity, null);            // hidden tile object: no entity (and "constructor" is not an own key)
  const c = ctxFake(); m.draw(c, { x: 0, y: 0, w: 16, h: 16 });
  assert.deepEqual(c.calls.filter((k) => k[0] === "rotate" || k[0] === "scale"), [["rotate", Math.PI / 2], ["scale", 2, 2]]);
  assert.deepEqual(c.calls.find((k) => k[0] === "translate" && k[2] === 16), ["translate", 0, 16]);
});
