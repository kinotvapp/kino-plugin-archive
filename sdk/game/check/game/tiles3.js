// Engine check page, third batch: remote and picked images, a video cutscene, first-person raycasting, the dialogue box and the
// page's own plugin script (kino.script / kino.web.post). Same rules as main.js: placeholder art made in code, every text via t().
import { button, cutscene, dialogue, imageUrl, joystick } from "./kit/index.mjs";
import { raycast, makeTexture, rgba } from "./kit/raycast.mjs";

// A TMDB poster: Kino always lets a game load TMDB images, even with "hosts": [].
const POSTER = "https://image.tmdb.org/t/p/w185/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg";

export function moreTiles(env) {
  const { tile, txt, mk, view, ctx, keys, ptrs, snd, L, safe, kino } = env;
  const note = (s, y = 28) => txt(s, 12, y, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
  const err = (e) => `${e?.code || "error"}: ${e?.message || e}`;
  const asImage = (url) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("decode failed")); i.src = url; });

  // ---------- Images: kino.image.load (TMDB), the kit's { remote } source, a refused host and kino.image.pick ----------
  {
    let shown = null, status = "-", picked = null;
    const load = async () => {
      status = "loading...";
      try { const r = await kino.image.load(POSTER); shown = await asImage(r.url); status = `load ok ${r.width}x${r.height} ${r.url}`; } catch (e) { status = "load " + err(e); }
    };
    const viaKit = async () => {
      try { const url = await imageUrl({ remote: POSTER, maxBytes: 500000 }); shown = await asImage(url); status = "kit {remote} ok " + url; } catch (e) { status = "kit {remote} " + err(e); }
    };
    const refused = async () => {
      try { await kino.image.load("https://example.com/x.png"); status = "example.com LOADED (must be refused)"; } catch (e) { status = "example.com -> " + err(e); }
    };
    const pick = async () => {
      try { const r = await kino.image.pick(); picked = await asImage(r.url); status = `pick ok ${r.width}x${r.height}`; } catch (e) { status = "pick " + err(e); }
    };
    const m = mk({ anchor: "bottom", layout: "grid", columns: 2, padding: 10 });
    m.add(button(L("Cargar póster", "Load poster"), load));
    m.add(button(L("Kit {remote}", "Kit {remote}"), viaKit));
    m.add(button(L("Host no permitido", "Refused host"), refused));
    m.add(button(L("Elegir foto", "Pick a photo"), pick));
    tile("images", "Imágenes", "Images", {
      menu: m,
      draw() {
        txt(status, 12, 28, { font: "11px monospace", maxWidth: view.viewW - 24, color: /error|LOADED|failed|not_/.test(status) && !/not_allowed/.test(status) ? "#ff5252" : "#5be37d" });
        const fit = (img, x, w) => { if (!img) return; const h = Math.min(view.viewH - 150, (img.height / img.width) * w); ctx.drawImage(img, x, 50, (img.width / img.height) * h, h); };
        fit(shown, 12, (view.viewW - 36) / 2); fit(picked, view.viewW / 2 + 6, (view.viewW - 36) / 2);
      },
    });
  }

  // ---------- Cutscene: a 2 s generated webm over the canvas ----------
  {
    // The press that skips also reaches the page's listeners: the menu takes no input while a scene plays, or the skip
    // would start it again.
    let said = "-", playing = false;
    const play = (skippable) => async () => {
      playing = true; said = "playing...";
      const r = await cutscene("assets/clip.webm", { skippable, muted: snd.muted }).done;
      said = JSON.stringify(r); setTimeout(() => { playing = false; }, 150);
    };
    const m = mk({ anchor: "center" });
    m.add(button(L("Reproducir (saltable)", "Play (skippable)"), play(true)));
    m.add(button(L("Reproducir (sin saltar)", "Play (unskippable)"), play(false)));
    tile("cutscene", "Cinemática", "Cutscene", {
      update(dt) { m.update(dt); },
      input(e) { if (!playing) m.handle(e); },
      draw() {
        note(L("Clip de prueba de 2 s; OK o toque lo salta", "2 s test clip; OK or a tap skips it"));
        m.draw(ctx, view.viewW, view.viewH);
        txt(said, 12, view.viewH - 40, { font: "12px monospace", color: "#ffd166" });
      },
    });
  }

  // ---------- Raycast: plain-code map, generated textures, a door and two sprites ----------
  {
    const brick = makeTexture(32, 32, (x, y) => ((y % 8 === 0 || (x + (y >> 3) * 8) % 16 === 0) ? rgba(90, 90, 90) : rgba(150, 70, 50)));
    const stone = makeTexture(32, 32, (x, y) => rgba(70 + ((x * 7 + y * 13) % 30), 80, 95));
    const metal = makeTexture(32, 32, (x, y) => rgba(110, 120, 140 + (x % 4) * 10));
    const orb = makeTexture(16, 16, (x, y) => ((x - 8) ** 2 + (y - 8) ** 2 < 40 ? rgba(240, 200, 60) : 0));
    const plant = makeTexture(16, 16, (x, y) => (y > 10 && x > 4 && x < 12 ? rgba(140, 90, 40) : Math.abs(x - 8) < (y < 11 ? 6 - Math.abs(y - 5) / 2 : 0) ? rgba(60, 170, 70) : 0));
    let rc, stick, look, said = "", lastDoor = null;
    tile("raycast", "Raycast", "Raycast", {
      enter() {
        rc = raycast({
          map: ["11111111", "1......1", "1.o....1", "1....p.1", "1112D111", "1......1", "1......1", "11111111"],
          legend: { 1: { wall: brick }, 2: { wall: stone }, D: { door: metal }, o: { sprite: { tex: orb, radius: 0.3 } }, p: { sprite: { tex: plant } } },
          spawn: { x: 1.5, y: 1.5, angle: 0.6 }, width: 240, height: 150, fov: 66,
          floor: "#3a3a3a", ceiling: "#1c1c24", fog: { color: "#000000", start: 2, end: 10 },
        });
        stick = joystick({ radius: 40, input: keys, side: "left", viewW: () => view.viewW });
        look = rc.touchLook({ pointers: ptrs, side: "right", sensitivity: 0.01, viewW: () => view.viewW });
        said = ""; lastDoor = null;
      },
      exit() { stick?.dispose(); look?.dispose(); stick = look = null; },
      update(dt) {
        rc.control(keys, dt, { moveSpeed: 2.5, turnSpeed: 2.2 });
        const p = rc.player;
        if (keys.pressed("ok")) { const d = rc.door(Math.floor(p.x + Math.cos(p.angle)), Math.floor(p.y + Math.sin(p.angle))); if (d) { d.toggle(); lastDoor = d; said = "door toggled"; } }
        if (keys.pressed("a")) { const h = rc.hitScan(p.angle); if (h.sprite) { rc.removeSprite(h.sprite); said = "hit sprite"; } else said = "miss"; }
        rc.update(dt);
      },
      draw() {
        rc.draw(ctx, 0, 0, view.viewW, view.viewH); rc.minimap(ctx, 4, 30, 4); stick?.draw(ctx);
        const p = rc.player;
        txt(`x ${p.x.toFixed(2)} y ${p.y.toFixed(2)} a ${p.angle.toFixed(2)} ${said}${lastDoor ? ` (${lastDoor.state} ${lastDoor.amount.toFixed(2)})` : ""}`, 12, view.viewH - 18, { font: "11px monospace", color: "#ffd166" });
      },
    });
  }

  // ---------- Dialogue: two pages, then a choice ----------
  {
    let box, result = "-", running = false;
    const talk = async () => {
      if (running) return; running = true; result = "talking";
      await box.say(L("Mago", "Wizard"), [L("Hola, viajero. Esta es la primera página.", "Hello, traveller. This is the first page."), L("Y esta es la segunda.", "And this is the second one.")]);
      const i = await box.choose(L("Mago", "Wizard"), L("¿Qué eliges?", "What do you choose?"), [L("La espada", "The sword"), L("El escudo", "The shield")], { cancel: true });
      result = "chosen index " + i; running = false;
    };
    tile("dialogue", "Diálogo", "Dialogue", {
      enter() { box = dialogue({ speed: 40, lines: 3, fit: view, style: { font: "14px sans-serif" }, sounds: { move: "move", select: "select" }, audio: snd, onChar: () => {} }); result = "-"; running = false; talk(); },
      exit() { box?.close(); },
      update(dt) { box.update(dt); },
      input(e) { if (box.handle(e)) return; if (e.type === "down" && e.key === "ok") talk(); },
      draw() { note(L("OK pasa la página; luego elige. OK de nuevo para repetir", "OK turns the page; then choose. OK again to repeat")); txt(result, 12, 48, { font: "13px monospace", color: "#ffd166" }); box.draw(ctx, view.viewW, view.viewH); },
    });
  }

  // ---------- Script: kino.script.call -> web_hello in plugin.js, and kino.web.post back ----------
  {
    let answer = "-", posted = "-", off = null;
    const m = mk({ anchor: "center" });
    m.add(button(L("Llamar web_hello", "Call web_hello"), async () => { answer = "..."; answer = JSON.stringify(await safe(kino.script.call("hello", { from: "page" }))); }));
    m.add(button(L("Export inexistente", "Missing export"), async () => { try { await kino.script.call("nope"); answer = "nope answered (must be not_found)"; } catch (e) { answer = err(e); } }));
    tile("script", "Script", "Script", {
      menu: m,
      enter() { off = kino.script.on((msg) => { posted = JSON.stringify(msg); }); },
      exit() { off?.(); off = null; },
      draw() {
        note(L("La página llama a su plugin.js; él responde y envía un mensaje", "The page calls its plugin.js; it answers and posts a message"));
        txt("call: " + answer, 12, view.viewH - 120, { font: "11px monospace", maxWidth: view.viewW - 24, color: "#5be37d" });
        txt("post: " + posted, 12, view.viewH - 60, { font: "11px monospace", maxWidth: view.viewW - 24, color: "#ffd166" });
      },
    });
  }
}
