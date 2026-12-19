// game/raycast.mjs: first-person grid raycasting (DDA, textures, doors, sprites, collision, Tiled import).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { raycast, fromTiled, castRay, projectSprite, moveCircle, makeTexture, rgba, sheetTextures } from "../game/raycast.mjs";
import { joystick } from "../game/touch.mjs";
import { scaffold } from "../init.mjs";
import { validate } from "../validate.mjs";

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} !~ ${b}`);
const solid = (c) => makeTexture(4, 4, () => c);
const RED = rgba(255, 0, 0), GREEN = rgba(0, 255, 0), BLUE = rgba(0, 0, 255), GREY = rgba(40, 40, 40), WHITE = rgba(255, 255, 255);
const room = (w, h) => Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => (r === 0 || c === 0 || r === h - 1 || c === w - 1 ? "1" : ".")).join(""));
const px = (img, x, y) => new Uint32Array(img.data.buffer)[y * img.width + x];

test("DDA axis-aligned: east hits the x-side of the border, north the y-side", () => {
  const rc = raycast({ map: room(5, 5) });
  const h = castRay(rc, 1.5, 2.5, 1, 0);
  assert.equal(h.hit, true); near(h.dist, 2.5); assert.equal(h.side, 0); assert.equal(h.mapX, 4); assert.equal(h.mapY, 2); assert.equal(h.tex, 1);
  const n = castRay(rc, 1.5, 2.5, 0, -1);
  near(n.dist, 1.5); assert.equal(n.side, 1); assert.equal(n.mapY, 0);
});

test("DDA diagonal: distance is in ray-vector units, hit point and a pillar", () => {
  const rc = raycast({ map: room(5, 5) });
  const h = castRay(rc, 1.5, 1.5, 2, 1);
  near(h.dist, 1.25); near(h.x, 4); near(h.y, 2.75); assert.equal(h.mapX, 4); assert.equal(h.mapY, 2);
  const p = raycast({ map: ["11111", "1...1", "1...1", "1..21", "11111"] });
  const q = castRay(p, 1.2, 1.5, 1, 1);
  assert.equal(q.mapX, 3); assert.equal(q.mapY, 3); assert.equal(q.tex, 2); assert.equal(q.side, 0); near(q.dist, 1.8);
});

test("DDA map edge: an open map stops at its border with the edge texture", () => {
  const rc = raycast({ map: ["....", "....", "...."], edge: 7 });
  const e = castRay(rc, 0.5, 1.5, 1, 0);
  assert.equal(e.hit, true); assert.equal(e.edge, true); near(e.dist, 3.5); assert.equal(e.tex, 7);
  near(castRay(rc, 0.5, 1.5, -1, 0).dist, 0.5);
  assert.equal(castRay(rc, 0.5, 1.5, 1, 0, {}, 2).hit, false, "maxDist cuts the ray");
});

test("fish-eye correction: a flat wall facing the player has one depth in every column", () => {
  const rc = raycast({ map: room(5, 9), spawn: { x: 1.5, y: 4.5, angle: 0 }, width: 64, height: 40, fov: 66 });
  rc.render();
  for (let x = 0; x < 64; x++) near(rc.zbuf[x], 2.5, 1e-9);
});

test("wall texture u: left to right on screen, flipped on the far sides", () => {
  const rc = raycast({ map: room(5, 5) });
  near(castRay(rc, 1.5, 2.25, 1, 0).u, 0.25);
  near(castRay(rc, 2.5, 2.25, -1, 0).u, 0.75);
  near(castRay(rc, 1.3, 2.5, 0, -1).u, 0.3);
  near(castRay(rc, 1.3, 2.5, 0, 1).u, 0.7);
});

test("projectSprite: ahead is the centre, the fov edge is the screen edge, behind is null", () => {
  const p = { x: 0, y: 0, angle: 0 };
  const a = projectSprite(p, 66, 320, 2, 0);
  near(a.screenX, 160); near(a.depth, 2);
  near(projectSprite(p, 66, 320, 2, 2 * Math.tan((33 * Math.PI) / 180)).screenX, 320);
  near(projectSprite(p, 66, 320, 2, -2 * Math.tan((33 * Math.PI) / 180)).screenX, 0);
  assert.equal(projectSprite(p, 66, 320, -1, 0), null);
  const turned = projectSprite({ x: 0, y: 0, angle: Math.PI / 2 }, 66, 320, 0, 3);
  near(turned.screenX, 160); near(turned.depth, 3);
});

test("sprites are clipped by the depth buffer: drawn in front of walls, hidden behind them", () => {
  const map = ["1111111111", "1........1", "1........1", "1...1....1", "1........1", "1........1", "1111111111"];
  const opts = { map, textures: { 1: solid(RED) }, floor: GREY, ceiling: GREY, width: 40, height: 24, spawn: { x: 1.5, y: 3.5, angle: 0 } };
  const front = raycast({ ...opts, sprites: [{ x: 3, y: 3.5, tex: solid(GREEN) }] });
  const img = front.render();
  assert.equal(px(img, 20, 12), GREEN, "sprite in front of the pillar");
  const behind = raycast({ ...opts, sprites: [{ x: 6.5, y: 3.5, tex: solid(GREEN) }] });
  const im2 = behind.render();
  for (let i = 0; i < 40 * 24; i++) assert.notEqual(new Uint32Array(im2.data.buffer)[i], GREEN, "sprite hidden behind the pillar");
  // partly hidden: every column that shows the sprite has a farther wall
  const part = raycast({ ...opts, sprites: [{ x: 6.5, y: 4.4, tex: solid(GREEN), scale: 1 }] });
  const im3 = part.render(), s = part.sprites[0];
  let shown = 0;
  for (let x = 0; x < 40; x++) for (let y = 0; y < 24; y++) if (px(im3, x, y) === GREEN) { shown++; assert.ok(part.zbuf[x] > s.depth, `column ${x}`); }
  assert.ok(shown > 0);
});

test("doors: closed blocks rays and movement, open lets both through, half-open hits only its closed part", () => {
  const rc = raycast({ map: ["11111", "1.D.1", "11111"], legend: { D: { door: solid(BLUE) } }, spawn: { x: 1.5, y: 1.5, angle: 0 }, radius: 0.25 });
  const d = rc.door(2, 1);
  assert.ok(d); assert.equal(d.state, "closed"); assert.equal(rc.door(1, 1), null);
  const h = castRay(rc, 1.5, 1.5, 1, 0);
  near(h.dist, 1); assert.equal(h.door, d);
  rc.move(2, 0);
  assert.ok(rc.player.x <= 2 - 0.25 + 1e-6, `stopped at ${rc.player.x}`);
  d.open(); rc.update(500);
  near(d.amount, 0.5); assert.equal(d.state, "opening");
  near(castRay(rc, 1.5, 1.6, 1, 0).dist, 1, 1e-9); // u = 0.6 >= amount: hits the closed part
  assert.equal(castRay(rc, 1.5, 1.4, 1, 0).door, null); // u = 0.4 < amount: passes
  rc.update(600);
  assert.equal(d.state, "open"); assert.equal(d.isOpen, true);
  near(castRay(rc, 1.5, 1.5, 1, 0).dist, 2.5);
  rc.move(2, 0);
  near(rc.player.x, 4 - 0.25, 1e-5);
  rc.player.x = 2.5; d.close(); rc.update(2000);
  assert.equal(d.isOpen, true, "never closes on the player");
  rc.player.x = 1.5; rc.update(2000);
  assert.equal(d.state, "closed");
  d.toggle(); assert.equal(d.state, "opening");
});

test("a door between walls above and below is a vertical plane, between left and right a horizontal one", () => {
  const rc = raycast({ map: ["111", "1.1", "1D1", "1.1", "111"], legend: { D: { door: 3 } } });
  const h = castRay(rc, 1.5, 1.5, 0, 1);
  near(h.dist, 1); assert.equal(h.side, 1); assert.equal(h.tex, 3);
});

test("moveCircle: radius collision slides along a wall", () => {
  const rc = raycast({ map: room(6, 6) });
  const p = moveCircle(rc, 1.5, 1.5, 0.5, -1, 0.25);
  near(p.y, 1.25, 1e-5); near(p.x, 2.0, 1e-9);
  const q = moveCircle(rc, 1.5, 1.5, 10, 0, 0.25); // a long step never tunnels
  near(q.x, 4.75, 1e-5);
});

test("plain-code map: string rows with a legend, runtime setWall, sprites added and removed", () => {
  const brick = solid(RED), metal = solid(BLUE), lamp = { tex: solid(WHITE) };
  const rc = raycast({ map: ["1111", "1.L1", "1D.1", "1111"], legend: { 1: { wall: brick }, D: { door: metal }, L: { sprite: lamp } }, spawn: { x: 1.5, y: 1.5, angle: 0 } });
  const id = rc.wall(0, 0);
  assert.ok(id > 0); assert.equal(rc.textures[id], brick);
  assert.equal(rc.door(1, 2).tex, rc.textures.indexOf(metal));
  assert.equal(rc.sprites.length, 1); near(rc.sprites[0].x, 2.5); near(rc.sprites[0].y, 1.5); assert.equal(rc.sprites[0].tex, lamp.tex);
  assert.equal(rc.solid(2, 2), false);
  rc.setWall(2, 2, brick);
  assert.equal(rc.wall(2, 2), id); assert.equal(rc.solid(2, 2), true);
  assert.equal(castRay(rc, 2.5, 1.5, 0, 1).mapY, 2);
  rc.setWall(2, 2, 0); assert.equal(rc.solid(2, 2), false);
  rc.setWall(1, 2, 0); assert.equal(rc.door(1, 2), null, "a wall edit replaces the door");
  const s = rc.addSprite({ x: 2.5, y: 2.5, tex: 1 });
  assert.equal(rc.sprites.length, 2); rc.removeSprite(s); assert.equal(rc.sprites.length, 1);
  assert.throws(() => raycast({ map: ["1?1"] }), /unknown map character/);
});

test("a numeric 2D array map works the same; a missing texture draws flat", () => {
  const rc = raycast({ map: [[1, 1, 1], [1, 0, 1], [1, 1, 1]], spawn: { x: 1.5, y: 1.5, angle: 0 }, width: 16, height: 10 });
  assert.equal(rc.wall(1, 1), 0); assert.equal(rc.wall(2, 1), 1);
  const img = rc.render();
  assert.equal(img.width, 16); assert.equal(img.height, 10);
  assert.notEqual(px(img, 8, 5) >>> 24, 0, "opaque");
});

test("fromTiled: wall layer gids, doors, sprites and the spawn", () => {
  const json = {
    width: 4, height: 4, tilewidth: 16, tileheight: 16, orientation: "orthogonal",
    tilesets: [{ firstgid: 1, name: "t", tilewidth: 16, tileheight: 16 }],
    layers: [
      { type: "tilelayer", name: "floor", width: 4, height: 4, data: new Array(16).fill(9) },
      { type: "tilelayer", name: "walls", width: 4, height: 4, data: [1, 1, 1, 1, 1, 0, 0, 2, 1, 0, 0, 1, 1, 1, 1, 1].map((v, i) => (i === 3 ? v | 0x80000000 : v)) },
      { type: "objectgroup", name: "things", objects: [
        { id: 1, type: "door", x: 16, y: 32, width: 16, height: 16, properties: [{ name: "texture", type: "int", value: 4 }] },
        { id: 2, class: "spawn", x: 24, y: 24, point: true, properties: [{ name: "angle", type: "float", value: 90 }] },
        { id: 3, type: "enemy", name: "e1", gid: 5, x: 32, y: 48, width: 16, height: 16 },
      ] },
    ],
  };
  const t = fromTiled(json);
  assert.deepEqual(t.map, [[1, 1, 1, 1], [1, 0, 0, 2], [1, 0, 0, 1], [1, 1, 1, 1]]);
  assert.deepEqual(t.doors.map((d) => [d.x, d.y, d.tex]), [[1, 2, 4]]);
  near(t.spawn.x, 1.5); near(t.spawn.y, 1.5); near(t.spawn.angle, Math.PI / 2);
  assert.equal(t.sprites.length, 1);
  const s = t.sprites[0];
  near(s.x, 2.5); near(s.y, 2.5); assert.equal(s.tex, 5); assert.equal(s.type, "enemy"); assert.equal(s.name, "e1");
  const rc = raycast({ ...t, textures: { 1: solid(RED) } });
  assert.ok(rc.door(1, 2)); near(rc.player.angle, Math.PI / 2); assert.equal(rc.sprites.length, 1);
  assert.throws(() => fromTiled({ ...json, layers: [] }), /tile layer/);
});

test("hitScan returns the nearest wall or sprite with a radius; lineOfSight sees through open space only", () => {
  const map = ["1111111", "1.....1", "1..1..1", "1.....1", "1111111"];
  const enemy = { x: 4.5, y: 1.5, radius: 0.3, tex: 1 }, lamp = { x: 3.5, y: 1.5, tex: 1 };
  const rc = raycast({ map, spawn: { x: 1.5, y: 1.5, angle: 0 }, sprites: [lamp, enemy] });
  const h = rc.hitScan(0);
  assert.equal(h.sprite, enemy, "a sprite without radius is not a target"); near(h.dist, 2.7, 1e-9);
  const w = rc.hitScan(0, { filter: (s) => s !== enemy });
  assert.equal(w.sprite, null); near(w.dist, 4.5); assert.equal(w.mapX, 6);
  assert.equal(rc.hitScan(Math.PI / 2).sprite, null);
  assert.equal(rc.lineOfSight({ x: 1.5, y: 2.5 }, { x: 5.5, y: 2.5 }), false, "the pillar blocks");
  assert.equal(rc.lineOfSight({ x: 1.5, y: 1.5 }, { x: 5.5, y: 1.5 }), true, "sprites never block sight");
  assert.equal(rc.lineOfSight({ x: 1.5, y: 1.5 }, { x: 2.5, y: 3.5 }), true, "a clear diagonal");
  const d = raycast({ map: ["11111", "1.D.1", "11111"], legend: { D: { door: 1 } } });
  assert.equal(d.lineOfSight({ x: 1.5, y: 1.5 }, { x: 3.5, y: 1.5 }), false);
  assert.equal(d.hitScan(0, { from: { x: 1.5, y: 1.5 } }).door, d.door(2, 1));
  d.door(2, 1).open(); d.update(5000);
  assert.equal(d.lineOfSight({ x: 1.5, y: 1.5 }, { x: 3.5, y: 1.5 }), true);
});

test("render: flat ceiling and floor colours, textured floor, fog darkens distance, side shading", () => {
  const base = { map: room(12, 5), width: 40, height: 30, spawn: { x: 1.5, y: 2.5, angle: 0 }, textures: { 1: solid(WHITE) } };
  const flat = raycast({ ...base, ceiling: "#102030", floor: RED }).render();
  assert.equal(px(flat, 0, 0), rgba(0x10, 0x20, 0x30)); assert.equal(px(flat, 0, 29), RED);
  const tex = raycast({ ...base, floor: solid(BLUE) }).render();
  assert.equal(px(tex, 20, 29), BLUE);
  const fogged = raycast({ ...base, fog: { color: "#000000", start: 0, end: 20 } });
  const distant = px(fogged.render(), 20, 15) & 255; // wall 9.5 cells away
  fogged.player.x = 8.5;
  const close = px(fogged.render(), 20, 15) & 255; // 2.5 cells away
  assert.ok(distant < close, `the far wall (${distant}) is darker than the near one (${close})`);
  const side = raycast({ ...base, spawn: { x: 1.5, y: 2.5, angle: -Math.PI / 2 }, sideShade: 0.5 }).render();
  near(px(side, 20, 15) & 255, 127, 1.01);
});

test("control: stick walks forward and turns, mouse look through captured move events", () => {
  let listener = null;
  const kino = { input: { on: (cb) => { listener = cb; return () => { listener = null; }; } } };
  const rc = raycast({ map: room(8, 8), spawn: { x: 2.5, y: 4.5, angle: 0 }, kino });
  const inp = (dx, dy) => ({ joystick: () => ({ dx, dy }), held: () => false });
  rc.control(inp(0, -1), 1000, { moveSpeed: 2 });
  near(rc.player.x, 4.5); near(rc.player.y, 4.5);
  rc.control(inp(1, 0), 500, { turnSpeed: 2 });
  near(rc.player.angle, 1);
  listener({ type: "move", dx: 100, dy: 0, captured: true, source: "mouse" });
  listener({ type: "move", x: 5, y: 5, pressed: false, source: "mouse" }); // hover moves are not look
  rc.control(inp(0, 0), 16, { mouse: 0.002 });
  near(rc.player.angle, 1.2);
  rc.control(inp(1, 0), 1000, { stick: "strafe", moveSpeed: 1 });
  near(rc.player.angle, 1.2);
  rc.destroy();
  assert.equal(listener, null);
});

test("resolution knob, draw scales the frame crisp, minimap draws walls and the player", () => {
  const rc = raycast({ map: room(4, 4), spawn: { x: 1.5, y: 1.5, angle: 0 } });
  assert.equal(rc.render().width, 320);
  rc.resolution(160, 100);
  assert.equal(rc.render().height, 100); assert.equal(rc.zbuf.length, 160);
  const calls = [];
  const octx = { putImageData: (...a) => calls.push(["put", ...a]) };
  const canvas = { width: 0, height: 0, getContext: () => octx };
  const ctx = { imageSmoothingEnabled: true, drawImage: (...a) => calls.push(["drawImage", ctx.imageSmoothingEnabled, ...a]), fillRect: (...a) => calls.push(["fillRect", ...a]), beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillStyle: "", strokeStyle: "" };
  const r2 = raycast({ map: room(4, 4), spawn: { x: 1.5, y: 1.5, angle: 0 }, width: 32, height: 20, canvas });
  r2.draw(ctx, 0, 0, 320, 200);
  assert.equal(calls[0][0], "put");
  assert.deepEqual(calls[1].slice(0, 2), ["drawImage", false]);
  assert.deepEqual(calls[1].slice(3), [0, 0, 320, 200]);
  assert.equal(ctx.imageSmoothingEnabled, true, "smoothing restored");
  calls.length = 0;
  r2.minimap(ctx, 10, 10, 4);
  assert.equal(calls.filter((c) => c[0] === "fillRect").length, 12 + 1, "12 border walls + the player");
});

test("sheetTextures: one texture per sheet frame, read back from a canvas", () => {
  const sheet = { frames: [{ sourceW: 2, sourceH: 1 }, { sourceW: 1, sourceH: 1 }], drawFrame: () => {} };
  const makeCanvas = (w, h) => ({ width: w, height: h, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }), clearRect() {} }) });
  const t = sheetTextures(sheet, { makeCanvas });
  assert.equal(t.length, 2); assert.equal(t[0].w, 2); assert.equal(t[1].h, 1); assert.equal(t[0].px[1], 0xffffffff);
});

// ---- fix round 1 ----

test("door textures are unmirrored from both sides and the gap is on the same world side", () => {
  const v = raycast({ map: ["11111", "1.D.1", "11111"], legend: { D: { door: 1 } } });
  near(castRay(v, 1.5, 1.25, 1, 0).u, 0.25); near(castRay(v, 3.5, 1.25, -1, 0).u, 0.75);
  v.door(2, 1).amount = 0.5;
  for (const [x, dx] of [[1.5, 1], [3.5, -1]]) {
    assert.equal(castRay(v, x, 1.4, dx, 0).door, null, "gap at the lower y from both sides");
    assert.equal(castRay(v, x, 1.6, dx, 0).door, v.door(2, 1));
  }
  near(castRay(v, 1.5, 1.6, 1, 0).u, 0.1); near(castRay(v, 3.5, 1.6, -1, 0).u, 0.9);
  const h = raycast({ map: ["111", "1.1", "1D1", "1.1", "111"], legend: { D: { door: 1 } } });
  near(castRay(h, 1.25, 3.5, 0, -1).u, 0.25); near(castRay(h, 1.25, 1.5, 0, 1).u, 0.75);
  h.door(1, 2).amount = 0.5;
  for (const [y, dy] of [[1.5, 1], [3.5, -1]]) {
    assert.equal(castRay(h, 1.4, y, 0, dy).door, null, "gap at the lower x from both sides");
    assert.equal(castRay(h, 1.6, y, 0, dy).door, h.door(1, 2));
  }
});

const fakePointers = () => {
  const cbs = { down: [], move: [], up: [] }, on = (k) => (cb) => { cbs[k].push(cb); return () => { cbs[k] = cbs[k].filter((f) => f !== cb); }; };
  return { cbs, onDown: on("down"), onMove: on("move"), onUp: on("up"), fire: (k, q) => { for (const f of cbs[k]) f(q); } };
};

test("touchLook: a drag on the right half turns the view while the left-half joystick walks", () => {
  const P = fakePointers();
  const stick = joystick({ pointers: P, side: "left", viewW: 320, showOn: "always" });
  const rc = raycast({ map: room(10, 10), spawn: { x: 5.5, y: 5.5, angle: 0 } });
  const look = rc.touchLook({ pointers: P, viewW: 320, sensitivity: 0.01 });
  const inp = { joystick: () => ({ dx: stick.dx, dy: stick.dy }), held: () => false };
  const L = { id: 1, x: 60, y: 150, type: "touch" }, R = { id: 2, x: 250, y: 100, type: "touch" };
  P.fire("down", L); P.fire("down", R);
  assert.equal(stick.active, true); assert.equal(look.active, true);
  P.fire("move", { ...L, y: 90 }); P.fire("move", { ...R, x: 270 });
  rc.control(inp, 1000, { moveSpeed: 1, turnSpeed: 0 });
  near(rc.player.angle, 0.2);
  assert.ok(rc.player.x > 5.5 || rc.player.y !== 5.5, "the stick walked");
  P.fire("up", R); P.fire("move", { ...R, x: 400 });
  rc.control(inp, 16, { turnSpeed: 0 });
  near(rc.player.angle, 0.2, 1e-9);
  P.fire("down", { id: 3, x: 300, y: 10, type: "mouse" }); P.fire("move", { id: 3, x: 200, y: 10, type: "mouse" });
  P.fire("down", { id: 4, x: 300, y: 10, type: "touch", claimed: true }); P.fire("move", { id: 4, x: 200, y: 10, type: "touch" });
  rc.control(inp, 16, { turnSpeed: 0 });
  near(rc.player.angle, 0.2, 1e-9, "mouse and claimed pointers are not look");
  const left = rc.touchLook({ pointers: P, viewW: () => 320, side: "left", sensitivity: 0.02 });
  P.fire("down", { id: 5, x: 100, y: 10, type: "touch" }); P.fire("move", { id: 5, x: 90, y: 10, type: "touch" });
  rc.control(inp, 16, { turnSpeed: 0 });
  near(rc.player.angle, 0.2 - 0.2);
  look.dispose(); left.dispose();
  assert.equal(P.cbs.move.length, 1, "only the joystick still listens");
});

test("init --kind game leaves raycast out; --with raycast copies it and validates", async () => {
  const root = mkdtempSync(join(tmpdir(), "kino-raycast-"));
  try {
    const plain = join(root, "plain"), rc = join(root, "rc"), both = join(root, "both");
    scaffold(plain, { kind: "game" });
    assert.ok(!existsSync(join(plain, "game/kit/raycast.mjs")));
    scaffold(rc, { kind: "game", with: ["raycast"] });
    assert.ok(existsSync(join(rc, "game/kit/raycast.mjs")));
    assert.ok(!existsSync(join(rc, "game/kit/rigid.mjs")));
    assert.deepEqual((await validate(rc)).problems, []);
    scaffold(both, { kind: "game", with: ["rigid", "raycast"] });
    for (const f of ["game/kit/raycast.mjs", "game/kit/rigid.mjs", "game/kit/vendor/planck/planck.mjs"]) assert.ok(existsSync(join(both, f)), f);
    assert.throws(() => scaffold(join(root, "x"), { kind: "game", with: ["images"] }), /--with images: a game takes only --with rigid,raycast/);
    assert.throws(() => scaffold(join(root, "y"), { with: ["raycast"] }), /unknown --with raycast/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Tiled gids line up with sheetTextures through firstgid", () => {
  const json = { width: 2, height: 1, tilewidth: 16, tileheight: 16, tilesets: [{ firstgid: 3, name: "t" }], layers: [{ type: "tilelayer", name: "walls", width: 2, height: 1, data: [3, 4] }] };
  const t = fromTiled(json);
  assert.equal(t.firstgid, 3);
  const sheet = { frames: [{ sourceW: 1, sourceH: 1 }, { sourceW: 2, sourceH: 1 }], drawFrame: () => {} };
  const makeCanvas = (w, h) => ({ width: w, height: h, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(w * h * 4) }), clearRect() {} }) });
  const tex = sheetTextures(sheet, { makeCanvas, firstId: t.firstgid });
  assert.equal(tex.length, 5); assert.equal(tex[2], undefined); assert.equal(tex[3].w, 1); assert.equal(tex[4].w, 2);
  const rc = raycast({ ...t, textures: tex });
  assert.equal(rc.textures[rc.wall(0, 0)].w, 1, "gid 3 = the sheet's first frame"); assert.equal(rc.textures[rc.wall(1, 0)].w, 2);
});

test("map validation and wide ids: a string map throws clearly; ids past 65535 are kept", () => {
  assert.throws(() => raycast({ map: "1111" }), /map must be an array of rows/);
  const rc = raycast({ map: room(4, 4) });
  rc.setWall(1, 1, 70000);
  assert.equal(rc.wall(1, 1), 70000);
});

test("a ray starting outside the map hits the edge at once", () => {
  const rc = raycast({ map: room(4, 4), edge: 2 });
  const h = castRay(rc, -1.5, 2.5, 1, 0);
  assert.equal(h.hit, true); assert.equal(h.edge, true); near(h.dist, 0); assert.equal(h.tex, 2);
});

test("render edge cases: odd height, a wall almost touching the camera, fog with start === end", () => {
  const W = 20, opaque = (img) => { const b = new Uint32Array(img.data.buffer); for (let i = 0; i < b.length; i++) assert.equal(b[i] >>> 24, 255, `pixel ${i}`); };
  const odd = raycast({ map: room(6, 5), width: W, height: 21, spawn: { x: 1.5, y: 2.5, angle: 0 }, fog: { start: 1, end: 6 } });
  const oi = odd.render();
  opaque(oi);
  const close = raycast({ map: room(5, 5), width: W, height: 16, radius: 0, spawn: { x: 3.999, y: 2.5, angle: 0 }, textures: { 1: solid(WHITE) } });
  const ci = close.render();
  opaque(ci); assert.equal(px(ci, 10, 0), WHITE); assert.equal(px(ci, 10, 15), WHITE); near(close.zbuf[10], 0.001, 1e-6);
  const step = raycast({ map: room(12, 5), width: W, height: 16, spawn: { x: 8.5, y: 2.5, angle: 0 }, textures: { 1: solid(WHITE) }, fog: { color: "#000000", start: 5, end: 5 } });
  assert.equal(px(step.render(), 10, 8), WHITE, "nearer than the fog wall: full colour");
  step.player.x = 1.5;
  assert.equal(px(step.render(), 10, 8), rgba(0, 0, 0), "beyond it: the fog colour");
});

test("sprites overlapping on screen: the nearer one wins whatever the list order", () => {
  const base = { map: room(12, 5), width: 40, height: 24, spawn: { x: 1.5, y: 2.5, angle: 0 }, floor: GREY, ceiling: GREY };
  const nearS = () => ({ x: 3.5, y: 2.5, tex: solid(GREEN) }), farS = () => ({ x: 6.5, y: 2.5, tex: solid(RED), scale: 3 });
  for (const list of [[nearS(), farS()], [farS(), nearS()]]) {
    const img = raycast({ ...base, sprites: list }).render();
    assert.equal(px(img, 20, 12), GREEN);
    let red = 0; for (let y = 0; y < 24; y++) if (px(img, 20, y) === RED) red++;
    assert.ok(red > 0, "the bigger far sprite still shows around the near one");
  }
});

test("control: diagonal walking is not faster; look is clamped and cleared on pause", () => {
  let listener = null, pause = null;
  const kino = { input: { on: (cb) => { listener = cb; return () => {}; } }, app: { onPause: (cb) => { pause = cb; return () => {}; } } };
  const rc = raycast({ map: room(10, 10), spawn: { x: 3.5, y: 3.5, angle: 0 }, kino });
  rc.control({ joystick: () => ({ dx: 0, dy: -1 }), held: (k) => k === "r" }, 1000, { moveSpeed: 1 });
  near(Math.hypot(rc.player.x - 3.5, rc.player.y - 3.5), 1);
  const still = { joystick: () => ({ dx: 0, dy: 0 }), held: () => false };
  for (let i = 0; i < 10; i++) listener({ type: "move", dx: 1000, dy: 0, captured: true, source: "mouse" });
  rc.control(still, 16, { mouse: 0.001 });
  near(rc.player.angle, 0.4, 1e-9);
  listener({ type: "move", dx: 100, dy: 0, captured: true, source: "mouse" });
  pause();
  rc.control(still, 16, { mouse: 0.001 });
  near(rc.player.angle, 0.4, 1e-9);
});
