// Starter game: a title menu (Play / Options / Exit) and a box that jumps over boxes. Replace the art in sprites/ and grow from here.
// Everything the page needs is inside this folder (the page has no network): the kit lives in ./kit.
import { fitScreen, input, loadAssets, loop, menu, button, slider, label, panel, records, scenes, overlaps, t, kinoTheme } from "./kit/index.mjs";

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
const view = fitScreen(canvas, { landscape: { w: 320, h: 180 }, portrait: { w: 180, h: 320 } });
const assets = await loadAssets({ images: { player: "sprites/player.png", box: "sprites/box.png" } });
const keys = input();
const best = records("starter.records");
const settings = { volume: 1 };
const COLORS = { sky: "#1c2233", ground: "#3b4a6b", text: "#ffffff" };
const manager = scenes({ size: () => view });

const drawText = (text, x, y, size = 10, align = "center") => {
  ctx.fillStyle = COLORS.text; ctx.font = `${size}px sans-serif`; ctx.textAlign = align; ctx.fillText(text, x, y);
};

// --- Title: Play / Options / Exit ---
const title = (() => {
  const m = menu({ fit: view, style: kinoTheme(), onBack: () => kino.app.exit() });
  m.add(button(t({ es: "Jugar", en: "Play" }), () => manager.switch("play", null, { type: "fade", duration: 250 })));
  m.add(button(t({ es: "Opciones", en: "Options" }), () => manager.push("options", null, null, { overlay: true })));
  m.add(button(t({ es: "Salir", en: "Exit" }), () => kino.app.exit()));
  return { menu: m, enter() {}, update: (dt) => m.update(dt), draw() { background(); m.draw(ctx, view.viewW, view.viewH); }, input: (e) => m.handle(e) };
})();

// --- Options: a volume slider ---
const options = (() => {
  const m = menu({ fit: view, style: kinoTheme(), onBack: () => manager.pop() });
  m.add(panel([
    label(t({ es: "Opciones", en: "Options" })),
    slider(t({ es: "Volumen", en: "Volume" }), { min: 0, max: 1, step: 0.1, value: settings.volume }, (v) => { settings.volume = v; }),
    button(t({ es: "Volver", en: "Back" }), () => manager.pop()),
  ]));
  return { update: (dt) => m.update(dt), draw() { m.draw(ctx, view.viewW, view.viewH); }, input: (e) => m.handle(e) };
})();

// --- Play: OK / tap jumps the player over the boxes ---
const play = (() => {
  let player, boxes, score, spawn, over;
  const groundY = () => Math.round(view.viewH * 0.75);
  return {
    enter() { player = { x: 40, y: 0, w: 16, h: 16, vy: 0 }; player.y = groundY() - 16; boxes = []; score = 0; spawn = 0; over = 0; },
    update(dt) {
      if (over) { over -= dt; if (over <= 0) manager.switch("title", null, { type: "fade", duration: 250 }); return; }
      const s = dt / 1000, g = groundY() - 16;
      if (keys.pressed("ok") && player.y >= g) player.vy = -260; // OK, space or tap
      player.vy += 700 * s; player.y = Math.min(g, player.y + player.vy * s);
      if (player.y >= g) player.vy = 0;
      spawn -= dt;
      if (spawn <= 0) { boxes.push({ x: view.viewW, y: g, w: 16, h: 16 }); spawn = 900 + Math.random() * 900; }
      for (const b of boxes) b.x -= 110 * s;
      boxes = boxes.filter((b) => b.x > -16);
      score += s * 10;
      if (boxes.some((b) => overlaps(player, b))) { over = 1200; best.add(Math.floor(score)); }
    },
    draw() {
      background();
      ctx.fillStyle = COLORS.ground; ctx.fillRect(0, groundY(), view.viewW, view.viewH - groundY());
      ctx.drawImage(assets.images.player, player.x, player.y);
      for (const b of boxes) ctx.drawImage(assets.images.box, b.x, b.y);
      drawText(`${t({ es: "Puntos", en: "Score" })} ${Math.floor(score)}`, 8, 14, 10, "left");
      if (over) drawText(t({ es: "Fin del juego", en: "Game over" }), view.viewW / 2, view.viewH / 2, 14);
    },
    input() {},
  };
})();

function background() {
  ctx.fillStyle = COLORS.sky; ctx.fillRect(0, 0, view.viewW, view.viewH);
}

manager.add("title", title); manager.add("options", options); manager.add("play", play);
manager.switch("title");
kino.input.on((e) => manager.input(e));
// The kit's loop pauses itself when Kino pauses the page and resumes it after.
loop({ update: (dt) => { manager.update(dt); keys.endFrame(); }, draw: () => manager.draw(ctx) });
