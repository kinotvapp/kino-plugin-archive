// Engine check page: a developer plugin that exercises every feature of the plugin web canvas and the game kit,
// so the engine can be verified on an emulator without a real game. Placeholder art only (drawn in code or the kit fixtures).
// Every tile is a scene; a tile grid menu opens them, `b` (or a tap on the top-left "back") returns to the grid.
import {
  fitScreen, input, loadAssets, loop, records, sound, camera, scenes, menu, button, toggle, slider, choice, label,
  t, kinoTheme, drawText, bitmapFont, camera3d, billboards, groundPlane, iso, world, box, tiles, tweens, easings,
  particles, cameraFx, pointers, joystick, touchButton, skin, nineSlice, textField,
} from "./kit/index.mjs";
import { probes, probes2, runProbe } from "./probes.js";
import { extraTiles } from "./tiles2.js";
import { moreTiles } from "./tiles3.js";
import { threeTile } from "./tiles3d.js";

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const view = fitScreen(canvas, { landscape: { w: 640, h: 360 }, portrait: { w: 360, h: 640 } });
const dpr = () => kino.device.dpr || 1;
const toLogical = (cx, cy) => ({ x: (cx * dpr() - view.offsetX) / view.scale, y: (cy * dpr() - view.offsetY) / view.scale });
const toL = (e) => toLogical(e.x, e.y); // kino.input coordinates are CSS px
const ptrs = pointers({ target: canvas, toLogical });
const keys = input({ pointers: ptrs });

// --- placeholder art, drawn in code ---
const mkCanvas = (w, h, draw) => { const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h); return c; };
const checker = mkCanvas(32, 32, (g) => { g.fillStyle = "#2d6a4f"; g.fillRect(0, 0, 32, 32); g.fillStyle = "#40916c"; g.fillRect(0, 0, 16, 16); g.fillRect(16, 16, 16, 16); });
const frameArt = (fill, stroke) => mkCanvas(24, 24, (g) => {
  g.fillStyle = fill; g.strokeStyle = stroke; g.lineWidth = 2; g.beginPath(); g.roundRect?.(1, 1, 22, 22, 6); if (!g.roundRect) g.rect(1, 1, 22, 22); g.fill(); g.stroke();
});
const handArt = mkCanvas(16, 16, (g) => { g.fillStyle = "#ffd166"; g.beginPath(); g.moveTo(1, 2); g.lineTo(15, 8); g.lineTo(1, 14); g.closePath(); g.fill(); });
const slice = { left: 8, top: 8, right: 8, bottom: 8 };

// --- placeholder sounds: short generated tones, no files ---
const wav = (freq, ms) => {
  const sr = 22050, n = Math.floor((sr * ms) / 1000), v = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin((2 * Math.PI * freq * i) / sr) * 9000 * (1 - i / n), true);
  return v.buffer;
};
const TONES = { move: 440, select: 660, back: 330, error: 180, beep: 880 };
let snd = { muted: false, play() {}, setMuted: async () => {}, ready: Promise.resolve() };
try {
  snd = sound(Object.fromEntries(Object.keys(TONES).map((k) => [k, k])), { fetchBytes: async (k) => wav(TONES[k], k === "error" ? 220 : 90) });
  await snd.ready;
} catch { /* no Web Audio: the sound tile just stays silent */ }
const sounds = { move: "move", select: "select", back: "back", error: "error" };

// --- assets: the kit fixtures, one placeholder animation per sprite format ---
const A = "assets/";
const fixtureSheet = { image: A + "sheet.png" };
const assets = await loadAssets({
  images: { player: "sprites/player.png", box: "sprites/box.png", fontImg: A + "font.png" },
  sheets: {
    asepriteArray: { ...fixtureSheet, json: A + "aseprite-array.json" },
    asepriteHash: { ...fixtureSheet, json: A + "aseprite-hash.json" },
    texturePacker: { ...fixtureSheet, json: A + "texturepacker-hash.json" },
    grid: { image: A + "sheet.png", grid: { frameW: 16, frameH: 16 } },
    frames: { frames: [0, 1, 2, 3].map((i) => `${A}run_${i}.png`) },
    single: A + "run_0.png",
  },
});
const fonts = await Promise.all(["font.fnt", "font.xml", "font.json"].map(async (f) => bitmapFont(await (await fetch(A + f)).text(), assets.images.fontImg)));

const settings = { runs: 0 };
kino.storage.get("enginecheck.runs").then((v) => kino.storage.set("enginecheck.runs", String((settings.runs = (Number(v) || 0) + 1)))).catch(() => {});

const manager = scenes({ size: () => view });
const hooks = { afterDraw: null }; // a tile may post-process the finished frame (postfx)
const log = []; // the input tester: last 10 events with their source
kino.input.on((e) => {
  log.unshift(`${e.type} ${e.key || e.dir || ""} ${e.x != null ? Math.round(e.x) + "," + Math.round(e.y) : ""}${e.dx != null ? " d" + Math.round(e.dx) + "," + Math.round(e.dy) : ""} [${e.source}]`);
  if (log.length > 10) log.pop();
  manager.input(e);
});

const FONT = "13px sans-serif";
const txt = (s, x, y, o = {}) => drawText(ctx, o.font || FONT, s, x, y, { color: "#fff", ...o });
const bg = () => { ctx.fillStyle = "#141a2b"; ctx.fillRect(0, 0, view.viewW, view.viewH); };
const theme = () => ({ ...kinoTheme(), font: "15px sans-serif", padding: 8 });
const mk = (o = {}) => menu({ fit: view, style: theme(), sounds, audio: snd, ...o });
const toGrid = () => manager.switch("grid");
const L = (es, en) => t({ es, en });
const safe = (p) => Promise.resolve(p).then((v) => v, (e) => "error: " + (e?.message || e));

// A tile: a scene with optional menu, plus the common back handling and title.
const grid = [];
function tile(id, es, en, def) {
  const m = def.menu;
  manager.add(id, {
    enter: (d) => def.enter?.(d),
    exit: () => def.exit?.(),
    update(dt) { def.update?.(dt); m?.update(dt); },
    draw() {
      bg(); def.draw?.();
      m?.draw(ctx, view.viewW, view.viewH); def.late?.();
      txt("< " + L("Atrás", "Back"), 8, 6, { color: "#9ab" }); txt(L(es, en), view.viewW - 8, 6, { align: "right", color: "#9ab" });
    },
    input(e) {
      if (e.type === "down" && e.key === "b") return def.back?.() ? undefined : toGrid();
      if (e.type === "tap") { const p = toL(e); if (p.x < 90 && p.y < 26) return def.back?.() ? undefined : toGrid(); }
      if (m?.handle(e)) return;
      def.input?.(e);
    },
  });
  grid.push({ id, es, en });
}

// ---------- 1. Input tester ----------
{
  const names = ["default", "none", "pointer", "crosshair", "grab", "text"];
  let status = "";
  const m = mk({ anchor: "bottom", layout: "row", padding: 10 });
  m.add(choice(L("Cursor", "Cursor"), names, 0, (i, n) => safe(kino.input.setCursor(n)).then((r) => { status = "setCursor " + n + " -> " + (typeof r === "string" ? r : "ok"); })));
  m.add(toggle(L("Capturar puntero", "Capture pointer"), false, (v) => safe(kino.input.capturePointer(v)).then((r) => { status = "capturePointer " + v + " -> " + (typeof r === "string" ? r : "ok"); })));
  tile("input", "Entradas", "Input", {
    menu: m,
    exit() { safe(kino.input.setCursor("default")); safe(kino.input.capturePointer(false)); },
    draw() {
      txt(L("Últimos 10 eventos (con su origen)", "Last 10 events (with source)"), 12, 28, { color: "#ffd166" });
      log.forEach((s, i) => txt(s, 12, 48 + i * 15, { font: "12px monospace", color: i ? "#cde" : "#fff" }));
      txt(`source: ${keys.source ?? "-"}   ${status}`, 12, view.viewH - 96, { font: "11px monospace", color: "#9ab", maxWidth: view.viewW - 24 });
    },
  });
}

// ---------- 2. Sprite formats ----------
{
  const sh = assets.sheets, all = (s) => s.define("all", [...s.frames.keys()]);
  [sh.texturePacker, sh.grid, sh.frames].forEach(all); sh.single.define("all", [0]);
  const defs = [["Aseprite array", sh.asepriteArray, "run"], ["Aseprite hash", sh.asepriteHash, "blink"], ["TexturePacker", sh.texturePacker, "all"],
    [L("Rejilla", "Grid"), sh.grid, "all"], [L("Fotogramas sueltos", "Loose frames"), sh.frames, "all"], [L("Imagen única", "Single image"), sh.single, "all"]];
  let players = [];
  tile("sprites", "Sprites", "Sprites", {
    enter() { players = defs.map(([, s, a]) => s.anim(a)); },
    update(dt) { players.forEach((p) => p.update(dt)); },
    draw() {
      const cols = view.viewW > view.viewH ? 3 : 2, cw = view.viewW / cols, ch = (view.viewH - 90) / Math.ceil(defs.length / cols);
      defs.forEach(([name], i) => {
        const cx = (i % cols) * cw + cw / 2, cy = 30 + Math.floor(i / cols) * ch;
        players[i].draw(ctx, cx - 32, cy + 8, { scale: 4 }); txt(name, cx, cy + 78, { align: "center", font: "12px sans-serif" });
      });
      fonts.forEach((f, i) => { txt(["fnt", "xml", "json"][i], 12 + i * 100, view.viewH - 44, { font: "11px sans-serif", color: "#9ab" }); drawText(ctx, f, "AVA Vi", 12 + i * 100, view.viewH - 28); });
    },
  });
}

// ---------- 3. Perspective ----------
{
  const cam = camera3d({ fov: 70, y: 2, viewW: 640, viewH: 360 });
  const items = Array.from({ length: 8 }, (_, k) => ({ x: Math.sin(k * 0.785) * 8, y: 0, z: Math.cos(k * 0.785) * 8, w: 2, h: 2, sprite: k % 2 ? assets.images.box : assets.images.player }));
  tile("perspective", "Perspectiva", "Perspective", {
    enter() { cam.yaw = 0; cam.x = 0; cam.z = 0; },
    update(dt) {
      const s = dt / 1000, p = keys.pointer, left = keys.held("left") || (p?.pressed && p.x < view.viewW / 2 && p.y > 40), right = keys.held("right") || (p?.pressed && p.x >= view.viewW / 2 && p.y > 40);
      cam.yaw += ((right ? 1 : 0) - (left ? 1 : 0)) * 1.5 * s;
      const fwd = (keys.held("up") ? 1 : 0) - (keys.held("down") ? 1 : 0);
      cam.x += Math.sin(cam.yaw) * fwd * 4 * s; cam.z += Math.cos(cam.yaw) * fwd * 4 * s;
    },
    draw() {
      cam.viewW = view.viewW; cam.viewH = view.viewH;
      ctx.fillStyle = "#6fa8dc"; ctx.fillRect(0, 0, view.viewW, view.viewH / 2);
      groundPlane(ctx, cam, { image: checker, tile: 4, rows: Math.ceil(view.viewH / 3) });
      billboards(ctx, cam, items);
      txt(L("Izq/Der gira, Arriba/Abajo avanza (o toca un lado)", "Left/Right turns, Up/Down moves (or touch a side)"), 12, 28, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
    },
  });
}

// ---------- 4. Isometric ----------
{
  const proj = iso({ tileW: 32, tileH: 16 });
  const me = { col: 2, row: 2 };
  const diamond = (x, y, c, a = 1) => { ctx.globalAlpha = a; ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(x, y - 8); ctx.lineTo(x + 16, y); ctx.lineTo(x, y + 8); ctx.lineTo(x - 16, y); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1; };
  const cube = (x, y, c) => { diamond(x, y - 12, c); ctx.fillStyle = "#0004"; ctx.fillRect(x - 16, y - 12, 16, 12); ctx.fillStyle = "#0007"; ctx.fillRect(x, y - 12, 16, 12); };
  tile("iso", "Isométrico", "Isometric", {
    update() {
      for (const [k, dc, dr] of [["right", 1, 0], ["left", -1, 0], ["down", 0, 1], ["up", 0, -1]]) if (keys.pressed(k) || keys.swiped(k)) { me.col = Math.max(0, Math.min(5, me.col + dc)); me.row = Math.max(0, Math.min(5, me.row + dr)); }
      const tp = keys.tapped();
      if (tp) { const q = proj.toWorld(toL(tp).x - view.viewW / 2, toL(tp).y - 90); me.col = Math.max(0, Math.min(5, Math.round(q.col))); me.row = Math.max(0, Math.min(5, Math.round(q.row))); }
    },
    draw() {
      ctx.save(); ctx.translate(view.viewW / 2, 90);
      for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) { const p = proj.toScreen(c, r); diamond(p.x, p.y, (c + r) % 2 ? "#4a5d8a" : "#3b4a6b"); }
      for (const o of proj.sort([{ col: 4, row: 1, c: "#c05a5a" }, { col: 1, row: 4, c: "#5ac07a" }, { ...me, c: "#ffd166" }])) { const p = proj.toScreen(o.col, o.row); cube(p.x, p.y, o.c); }
      ctx.restore();
      txt(L("Flechas, deslizar o tocar para mover el cubo", "Arrows, swipe or tap to move the cube"), 12, view.viewH - 24, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
    },
  });
}

// ---------- 5. World: layers + colliders ----------
{
  let w, ground, boxE, trig, lit = false;
  const gy = () => view.viewH - 48;
  tile("world", "Mundo", "World", {
    enter() {
      w = world({ layers: [{ name: "bg", order: 0 }, { name: "main", order: 1 }] }); lit = false;
      const solid = (c, r) => r === 2 || (r === 1 && c >= 14 && c <= 17);
      ground = w.add({ x: 0, y: gy(), layer: "bg", solid: true, group: "ground", collidesWith: ["box"], collider: tiles({ cols: 40, rows: 3, size: 16, solid }),
        sprite: { draw(g, x, y) { for (let r = 0; r < 3; r++) for (let c = 0; c < 40; c++) if (solid(c, r)) { g.fillStyle = (c + r) % 2 ? "#4a5d8a" : "#3b4a6b"; g.fillRect(x + c * 16, y + r * 16, 16, 16); } } } });
      trig = w.add({ x: 14 * 16, y: gy() - 8, w: 64, h: 24, layer: "main", trigger: true, group: "trig", collidesWith: ["box"], collider: box({ w: 64, h: 24 }),
        sprite: { draw(g, x, y) { g.fillStyle = lit ? "#ffd166" : "#ffd16633"; g.fillRect(x, y, 64, 24); } } });
      boxE = w.add({ x: 40, y: 10, w: 16, h: 16, vx: 0, vy: 0, layer: "main", solid: true, group: "box", collidesWith: ["ground", "trig"], collider: box({ w: 16, h: 16 }), sprite: assets.images.box });
      w.onCollide((a, b, kind) => { if (a === trig || b === trig) lit = kind !== "exit"; });
    },
    update(dt) {
      ground.y = gy(); trig.y = gy() - 8;
      const p = keys.pointer, dir = (keys.held("right") || (p?.pressed && p.x > boxE.x + 24) ? 1 : 0) - (keys.held("left") || (p?.pressed && p.x < boxE.x - 8) ? 1 : 0);
      boxE.vx = dir * 90; boxE.vy += 520 * (dt / 1000);
      w.step(dt);
      if (boxE.contacts.ground) boxE.vy = 0;
      if (keys.pressed("ok") || boxE.y > view.viewH) { boxE.x = 40; boxE.y = 10; boxE.vy = 0; }
    },
    draw() {
      w.draw(ctx, camera());
      txt(lit ? L("Disparador: ENCENDIDO", "Trigger: LIT") : L("Disparador: apagado", "Trigger: off"), 12, 28, { color: lit ? "#ffd166" : "#fff" });
      txt(L("Izq/Der mueve la caja, OK/toque la reinicia", "Left/Right moves the box, OK/tap resets it"), 12, 46, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
    },
  });
}

// ---------- 6. Touch controls ----------
{
  let stick, btnA, btnX, me = { x: 100, y: 100, c: "#ffd166", pulse: 0 };
  tile("touch", "Táctil", "Touch", {
    enter() {
      btnA = touchButton({ x: 0, y: 0, r: 34, label: "A", key: "a", input: keys });
      btnX = touchButton({ x: 0, y: 0, r: 34, label: "X", key: "x", input: keys });
      stick = joystick({ x: 0, y: 0, radius: 50, input: keys });
    },
    exit() { for (const c of [stick, btnA, btnX]) { c.dispose(); } stick.active = false; stick.dx = stick.dy = 0; },
    update(dt) {
      stick.x = 80; stick.y = view.viewH - 80; btnA.x = view.viewW - 50; btnA.y = view.viewH - 110; btnX.x = view.viewW - 120; btnX.y = view.viewH - 50;
      const j = keys.joystick(), s = dt / 1000;
      me.x = Math.max(0, Math.min(view.viewW - 16, me.x + j.dx * 120 * s)); me.y = Math.max(40, Math.min(view.viewH - 16, me.y + j.dy * 120 * s));
      if (keys.pressed("a")) me.pulse = 300;
      if (keys.pressed("x")) me.c = me.c === "#ffd166" ? "#7bdff2" : "#ffd166";
      me.pulse = Math.max(0, me.pulse - dt);
    },
    draw() {
      const k = 1 + me.pulse / 300; ctx.fillStyle = me.c; ctx.fillRect(me.x - (k - 1) * 8, me.y - (k - 1) * 8, 16 * k, 16 * k);
      for (const c of [stick, btnA, btnX]) c.draw(ctx);
      txt(`${L("Origen", "Source")}: ${keys.source ?? "-"} - ${stick.visible ? L("controles visibles", "controls shown") : L("controles ocultos (mando/teclado)", "controls hidden (remote/keyboard/gamepad)")}`, 12, 28, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
    },
  });
}

// ---------- 7. Menu: skins, cursor, sounds, bitmap font ----------
{
  const S = { page: 0, skin: 0, vol: 0.6, sound: true, diff: 1, msg: "" };
  const vector = { ...theme(), focused: { background: "#2f7de1", color: "#ffffff" }, pressed: { background: "#1a4f99" }, disabled: { color: "#8892a6" } };
  const spriteSkin = skin({ normal: nineSlice(frameArt("#33405f", "#8aa4d8"), slice), focused: nineSlice(frameArt("#4d6aa8", "#ffffff"), slice), pressed: nineSlice(frameArt("#20294a", "#ffd166"), slice), disabled: nineSlice(frameArt("#2a2f3d", "#555b6b"), slice) });
  const sprite = { ...theme(), skin: spriteSkin, color: "#ffffff", padding: 10 };
  const pageNames = [L("Título", "Title"), L("Pausa", "Pause"), L("Opciones", "Options")], skinNames = [L("Vectorial", "Vector"), L("Sprite", "Sprite")];
  const menus = [], pageC = [], skinC = [], groups = [];
  const build = (kind) => {
    const m = mk({ style: kind ? sprite : vector, cursor: kind ? { sprite: handArt, slideMs: 120, align: "left" } : undefined });
    const g = [[], [], []], on = (p, w) => { g[p].push(w); return m.add(w); };
    pageC.push(m.add(choice(L("Menú", "Menu"), pageNames, 0, (i) => { S.page = i; sync(); })));
    skinC.push(m.add(choice(L("Estilo", "Style"), skinNames, kind, (i) => { S.skin = i; sync(); })));
    on(0, button(L("Jugar", "Play"), () => { S.msg = L("Jugar", "Play"); }));
    on(0, button(L("Opciones", "Options"), () => { S.page = 2; sync(); }));
    on(0, button(L("Bloqueado", "Locked"), () => {}, { disabled: true }));
    on(0, label("AVA Vi AV", { style: { font: fonts[0] } }));
    on(1, button(L("Continuar", "Resume"), () => { S.msg = L("Continuar", "Resume"); }));
    on(1, button(L("Salir", "Quit"), () => { S.msg = L("Salir", "Quit"); }));
    on(2, toggle(L("Sonido", "Sound"), S.sound, (v) => { S.sound = v; snd.muted = !v; }));
    on(2, slider(L("Volumen", "Volume"), { min: 0, max: 1, step: 0.1, value: S.vol }, (v) => { S.vol = v; }));
    on(2, choice(L("Dificultad", "Difficulty"), [L("Fácil", "Easy"), L("Normal", "Normal"), L("Difícil", "Hard")], S.diff, (i) => { S.diff = i; }));
    menus.push(m); groups.push(g);
    return m;
  };
  const sync = () => {
    pageC.forEach((c) => { c.index = S.page; }); skinC.forEach((c) => { c.index = S.skin; });
    groups.forEach((g) => g.forEach((ws, p) => ws.forEach((w) => { w.visible = p === S.page; })));
  };
  const vm = build(0), sm = build(1); sync();
  tile("menu", "Menú", "Menu", {
    menu: { update: (dt) => { vm.update(dt); sm.update(dt); }, draw: (c, w, h) => (S.skin ? sm : vm).draw(c, w, h), handle: (e) => (S.skin ? sm : vm).handle(e) },
    draw() { txt(S.msg ? `> ${S.msg}` : L("D-pad, toque o ratón; cambia el estilo en vivo", "D-pad, touch or mouse; switch the style live"), 12, 28, { font: "11px sans-serif", maxWidth: view.viewW - 24 }); },
  });
}

// ---------- 8. Motion: tweens, easings, particles, camera shake, scene transitions ----------
{
  const easeNames = Object.keys(easings), trNames = ["fade", "crossfade", "slide", "wipe", "iris", "pixelate"];
  const tw = tweens(), parts = particles({ max: 300 }), cam = camera(), fx = cameraFx(cam, { size: () => view });
  const logo = { x: 0, rot: 0 };
  let easeI = 0, trI = 0;
  const restart = () => { tw.clear(); logo.x = 0; tw.to(logo, { x: 1 }, { duration: 1500, ease: easeNames[easeI], yoyo: true, repeat: 1e6 }); };
  const m = mk({ anchor: "bottom", layout: "grid", columns: 2, padding: 10 });
  m.add(choice(L("Suavizado", "Easing"), easeNames, 0, (i) => { easeI = i; restart(); }));
  m.add(choice(L("Transición", "Transition"), trNames, 0, (i) => { trI = i; }));
  m.add(button(L("Ráfaga + sacudida", "Burst + shake"), () => { parts.burst(view.viewW / 2, view.viewH / 2 - 20, { count: 40, speed: [60, 200], life: [400, 900], gravity: 200, colors: ["#ffd166", "#ef476f", "#06d6a0"], shape: "circle", size: [2, 5] }); fx.shake(8, 400); }));
  m.add(button(L("Cambiar de escena", "Switch scene"), () => manager.switch("alt", trI, { type: trNames[trI], duration: 600, dir: "left" })));
  const colors = ["#7a2e4d", "#2e7a5a", "#2e4d7a", "#7a6a2e", "#5a2e7a", "#2e6a7a"];
  manager.add("alt", {
    enter(i) { this.i = i; },
    update() {}, draw() { ctx.fillStyle = colors[this.i ?? 0]; ctx.fillRect(0, 0, view.viewW, view.viewH); txt(`${trNames[this.i ?? 0]} - ${L("OK o toque para volver", "OK or tap to go back")}`, view.viewW / 2, view.viewH / 2, { align: "center" }); },
    input(e) { if ((e.type === "down" && (e.key === "ok" || e.key === "b")) || e.type === "tap") manager.switch("motion", null, { type: trNames[trI], duration: 600, dir: "right" }); },
  });
  tile("motion", "Movimiento", "Motion", {
    menu: m,
    enter() { restart(); },
    update(dt) { tw.update(dt); parts.update(dt); fx.update(dt); logo.rot += dt / 1000; },
    draw() {
      ctx.save(); fx.apply(ctx);
      const x = 40 + logo.x * (view.viewW - 120), y = 90;
      ctx.save(); ctx.translate(x + 20, y + 20); ctx.rotate(logo.rot); ctx.fillStyle = "#4da3ff"; ctx.fillRect(-20, -20, 40, 40); ctx.restore();
      txt("K", x + 20, y + 12, { align: "center", font: "bold 24px sans-serif" });
      parts.draw(ctx);
      ctx.restore(); fx.drawOverlay(ctx);
      txt(`${L("Suavizado", "Easing")}: ${easeNames[easeI]}`, 12, 28, { font: "12px sans-serif" });
    },
  });
}

// ---------- 9. Scaling readout + orientation ----------
{
  let changes = 0;
  kino.device.onChange?.(() => { changes++; });
  const m = mk({ anchor: "bottom", layout: "row", padding: 10 });
  [["any", L("Ambas", "Both")], ["landscape", L("Horizontal", "Landscape")], ["portrait", L("Vertical", "Portrait")]].forEach(([v, name]) => m.add(button(name, () => safe(kino.app.setOrientation(v)))));
  tile("scaling", "Escala", "Scaling", {
    menu: m,
    draw() {
      const d = kino.device, sa = d.safeArea || {};
      [`kind ${d.kind}   orientation ${d.orientation}   lang ${d.lang}`, `device ${d.width}x${d.height} css px @ dpr ${d.dpr}`,
        `view ${view.viewW}x${view.viewH}   scale ${view.scale}   offset ${view.offsetX},${view.offsetY}`,
        `safeArea t${sa.top} r${sa.right} b${sa.bottom} l${sa.left}   reducedMotion ${d.reducedMotion}`, `onChange x${changes}`]
        .forEach((s, i) => txt(s, 12, 32 + i * 18, { font: "12px monospace", maxWidth: view.viewW - 24 }));
      ctx.strokeStyle = "#ffd166"; ctx.strokeRect(0.5, 0.5, view.viewW - 1, view.viewH - 1);
    },
  });
}

// ---------- 10. Sound ----------
{
  let said = "";
  const m = mk({ anchor: "center" });
  Object.keys(TONES).forEach((k) => m.add(button(`${L("Sonido", "Sound")}: ${k}`, () => { snd.play(k); said = k; })));
  m.add(toggle(L("Silenciar", "Mute"), snd.muted, (v) => { safe(snd.setMuted(v)); }));
  tile("sound", "Sonido", "Sound", { menu: m, draw() { txt(`${said} (${snd.muted ? L("silenciado", "muted") : "on"})`, 12, 28); } });
}

// ---------- 11. Records ----------
{
  const rec = records("enginecheck.records");
  let top = [], stored = [];
  const refresh = async () => { top = await rec.top(); stored = await kino.storage.keys(); };
  const m = mk({ anchor: "bottom", layout: "row", padding: 10 });
  m.add(button(L("Sumar puntuación", "Add score"), async () => { await rec.add(Math.floor(Math.random() * 1000)); refresh(); }));
  m.add(button(L("Borrar", "Clear"), async () => { await kino.storage.remove("enginecheck.records"); refresh(); }));
  tile("records", "Récords", "Records", {
    menu: m, enter: refresh,
    draw() {
      txt(`${L("Arranques (sobrevive al reinicio)", "Starts (survives restart)")}: ${settings.runs}`, 12, 28, { color: "#ffd166" });
      top.forEach((v, i) => txt(`${i + 1}. ${v}`, 12, 52 + i * 15, { font: "12px monospace" }));
      txt(`storage keys: ${JSON.stringify(stored)}`, 12, view.viewH - 90, { font: "11px monospace", maxWidth: view.viewW - 24, color: "#9ab" });
    },
  });
}

// ---------- 12. Room ping (Phase 3) ----------
{
  const lines = [];
  const note = (s) => { lines.unshift(String(s).slice(0, 110)); if (lines.length > 6) lines.pop(); };
  const call = (name, fn) => async () => { const r = await safe((async () => fn())()); note(`${name}: ${typeof r === "string" ? r : JSON.stringify(r)}`); };
  let n = 0, last = 0, words = "";
  const m = mk({ anchor: "bottom", layout: "grid", columns: 3, padding: 10 });
  m.add(button(L("Abrir sala", "Open room"), call("open", () => kino.room.open({ ttlMin: 10, max: 2 }))));
  // The guest types the host's words here; Kino's own dialog then asks for the code.
  m.add(textField(L("Palabras", "Words"), { hint: L("las de la otra sala", "the other room's"), maxLength: 80 }, (v) => { words = v || ""; }));
  m.add(button(L("Unirse", "Join"), call("join", () => kino.room.join({ words }))));
  m.add(button(L("Enviar ping", "Send ping"), call("send", () => kino.room.send({ ping: ++n }))));
  m.add(button(L("Leer buzón", "Read inbox"), call("inbox", async () => { const r = await kino.room.inbox({ since: last }); last = r.last ?? last; return r; })));
  m.add(button(L("Miembros", "Members"), call("members", () => kino.room.members())));
  m.add(button(L("Estado", "State"), call("state", () => kino.room.state())));
  m.add(button(L("Cerrar sala", "Close room"), call("close", () => kino.room.close())));
  tile("room", "Sala", "Room", {
    menu: m, exit() { safe(kino.room?.close()); },
    draw() { txt(L("Abre una sala (otro aparato se une con su código), envía pings y lee el buzón", "Open a room (another device joins with its code), send pings and read the inbox"), 12, 28, { font: "11px sans-serif", maxWidth: view.viewW - 24 }); lines.forEach((s, i) => txt(s, 12, 62 + i * 14, { font: "11px monospace", maxWidth: view.viewW - 24 })); },
  });
}

// ---------- 13. Haptics (Phase 3) ----------
{
  let said = "";
  const go = (name, args) => async () => { said = `${name}: ${JSON.stringify(await safe(kino.haptics.vibrate(...args)))}`; };
  const m = mk({ anchor: "center" });
  m.add(button(L("Corta", "Short"), go("short", [80])));
  m.add(button(L("Patrón", "Pattern"), go("pattern", [[100, 80, 100, 80, 200]])));
  m.add(button(L("Fuerte", "Strong"), go("strong", [300, { strength: 1 }])));
  m.add(button(L("Mando", "Gamepad"), go("gamepad", [200, { on: "gamepad" }])));
  tile("haptics", "Vibración", "Haptics", { menu: m, draw() { txt(`available: ${JSON.stringify(kino.haptics?.available)}`, 12, 28); txt(said, 12, 46); } });
}

// ---------- 14. Network probe: every row must say blocked ----------
{
  const state = {};
  const m = mk({ layout: "grid", columns: 2, padding: 28, gap: 6, style: { ...theme(), font: "13px sans-serif", padding: 6 } });
  const widgets = {};
  const paint = (p) => {
    const s = state[p.id], w = widgets[p.id];
    w.text = `${L(p.es, p.en)}: ${s === undefined ? "-" : s === "..." ? "..." : s === "reached" ? "REACHED" : L("bloqueado", "blocked")}${p.detail ? ` (${p.detail})` : ""}`;
    w.style = s === "reached" ? { color: "#ff5252", background: "#4a1414" } : s === "blocked" ? { color: "#5be37d" } : {};
  };
  const run = async (p) => { state[p.id] = "..."; paint(p); state[p.id] = await runProbe(p); paint(p); };
  m.add(button(L("Probar todo", "Run all"), () => Promise.all(probes.map(run))));
  for (const p of probes) { widgets[p.id] = m.add(button("", () => run(p))); paint(p); }
  tile("network", "Red", "Network", {
    menu: m,
    draw() { const r = Object.values(state).filter((s) => s === "reached").length; txt(r ? `${r} REACHED` : L("Nada alcanzado", "Nothing reached"), view.viewW / 2, 6, { align: "center", color: r ? "#ff5252" : "#5be37d" }); },
  });
}

// ---------- 14b. Network probe, round 2: the cases a review found past the first wall ----------
{
  const state = {};
  const m = mk({ layout: "grid", columns: 1, padding: 28, gap: 6, style: { ...theme(), font: "11px sans-serif", padding: 6 } });
  const widgets = {};
  const paint = (p) => {
    const s = state[p.id], w = widgets[p.id];
    w.text = `${L(p.es, p.en)}: ${s === undefined ? "-" : s === "..." ? "..." : s === "reached" ? "REACHED" : L("bloqueado", "blocked")}${p.detail ? ` (${p.detail})` : ""}`;
    w.style = s === "reached" ? { color: "#ff5252", background: "#4a1414" } : s === "blocked" ? { color: "#5be37d" } : {};
  };
  const run = async (p) => { state[p.id] = "..."; paint(p); state[p.id] = await runProbe(p); paint(p); };
  m.add(button(L("Probar todo", "Run all"), () => Promise.all(probes2.map(run))));
  for (const p of probes2) { widgets[p.id] = m.add(button("", () => run(p))); paint(p); }
  tile("network2", "Red 2", "Network 2", {
    menu: m,
    draw() { const r = Object.values(state).filter((s) => s === "reached").length; txt(r ? `${r} REACHED` : L("Nada alcanzado", "Nothing reached"), view.viewW / 2, 6, { align: "center", color: r ? "#ff5252" : "#5be37d" }); },
  });
}

extraTiles({ tile, txt, mk, view, ctx, canvas, keys, ptrs, snd, L, toL, hooks, theme, safe, kino });
moreTiles({ tile, txt, mk, view, ctx, keys, ptrs, snd, L, safe, kino });
threeTile({ tile, txt, view, ctx, keys, ptrs, L });

// ---------- Grid ----------
{
  const m = mk({ layout: "grid", columns: 3, anchor: "top", padding: 36, gap: 8 });
  for (const g of grid) m.add(button(L(g.es, g.en), () => manager.switch(g.id)));
  manager.add("grid", {
    enter() {}, update: (dt) => m.update(dt),
    draw() { bg(); txt(L("Comprobación del motor", "Engine check"), view.viewW / 2, 10, { align: "center", font: "bold 16px sans-serif" }); m.draw(ctx, view.viewW, view.viewH); },
    input: (e) => m.handle(e),
  });
}

manager.switch("grid");
// The kit's loop pauses itself when Kino pauses the page and resumes it after.
loop({ update: (dt) => { manager.update(dt); keys.endFrame(); }, draw: () => { manager.draw(ctx); hooks.afterDraw?.(); } });
