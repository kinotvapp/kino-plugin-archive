// Engine check page, second batch of tiles: arcade and rigid physics, Tiled, audio, achievements, path finding, post-processing,
// debug tools, the storage probe, motion sensors, the text prompt and opening a title. Same rules as main.js: placeholder art, every text via t().
import {
  world, box, tiles, physics, controller, camera, overlaps, loadTiled, audio, achievements, achievementToast, achievementsMenu,
  grid as pathGrid, astar, flowField, fpsMeter, debugOverlay, touchButton, joystick, button, toggle, slider, textField, tilt, shake,
} from "./kit/index.mjs";
import { rigidWorld } from "./kit/rigid.mjs";
import { postfx } from "./kit/postfx.mjs";

export function extraTiles(env) {
  const { tile, txt, mk, view, ctx, canvas, keys, ptrs, snd, L, toL, hooks, theme, safe } = env;
  const note = (s, y = 28) => txt(s, 12, y, { font: "11px sans-serif", maxWidth: view.viewW - 24 });

  // On-screen controls shared by the platformer tiles: a stick and one jump button, hidden by the kit when a remote/gamepad is used.
  const pad = () => {
    let stick, btn;
    return {
      make() { btn = touchButton({ x: 0, y: 0, r: 30, label: "A", key: "a", input: keys }); stick = joystick({ radius: 44, input: keys }); },
      layout() { stick.x = 70; stick.y = view.viewH - 70; btn.x = view.viewW - 50; btn.y = view.viewH - 70; },
      draw() { stick.draw(ctx); btn.draw(ctx); },
      dispose() { for (const c of [stick, btn]) c.dispose(); stick.active = false; stick.dx = stick.dy = 0; btn.held = false; },
    };
  };
  const rectSprite = (e, color, round) => ({ draw(g, x, y) { g.fillStyle = color; if (round) { g.beginPath(); g.arc(x + e.w / 2, y + e.h / 2, e.w / 2, 0, Math.PI * 2); g.fill(); } else g.fillRect(x, y, e.w, e.h); } });
  const add = (w, e, color, round) => { e.sprite = rectSprite(e, color, round); e.layer = "main"; return w.add(e); };
  const jumpPressed = () => keys.pressed("a") || keys.pressed("ok") || keys.pressed("up");

  // ---------- Arcade physics ----------
  {
    let w, p, ground, plank, mover, me, ctl, balls, controls = pad(), status = "";
    const COLS = 22, gy = () => view.viewH - 48, ox = () => Math.floor((view.viewW - COLS * 16) / 2);
    tile("arcade", "Física arcade", "Arcade physics", {
      enter() {
        w = world({ layers: [{ name: "main", order: 1 }] }); p = physics(w, { gravity: { x: 0, y: 900 } });
        const solid = (c, r) => r >= 1 || (r === 0 && (c === 6 || c === 7 || c === 8));
        ground = add(w, { x: 0, y: gy(), w: COLS * 16, h: 48, solid: true, group: "g", collidesWith: ["b"], collider: tiles({ cols: COLS, rows: 3, size: 16, solid, slope: (c, r) => (r === 0 && c === 6 ? "/" : null) }) }, "#3b4a6b");
        ground.sprite = { draw(g, x, y) { for (let r = 0; r < 3; r++) for (let c = 0; c < COLS; c++) if (solid(c, r)) { g.fillStyle = r === 0 ? "#6b7fb0" : "#3b4a6b"; if (r === 0 && c === 6) { g.beginPath(); g.moveTo(x + c * 16, y + 16); g.lineTo(x + c * 16 + 16, y); g.lineTo(x + c * 16 + 16, y + 16); g.fill(); } else g.fillRect(x + c * 16, y + r * 16, 16, 16); } } };
        plank = add(w, { x: 150, y: gy() - 70, w: 64, h: 6, solid: true, oneWay: "up", group: "g", collidesWith: ["b"], collider: box({}) }, "#c9a050");
        mover = add(w, { x: 240, y: gy() - 40, w: 56, h: 8, vx: 40, vy: 0, solid: true, group: "g", collidesWith: ["b"], collider: box({}), body: { type: "kinematic" } }, "#7bdff2");
        const bd = (e, color, b, round) => add(w, { vx: 0, vy: 0, solid: true, group: "b", collidesWith: ["g", "b"], collider: box({}), body: { type: "dynamic", ...b }, ...e }, color, round);
        me = bd({ x: 40, y: gy() - 40, w: 12, h: 16 }, "#ffd166", { friction: 900, maxSpeed: { x: 110 } });
        ctl = controller(me, { jumpSpeed: 340, coyoteMs: 100, bufferMs: 120, runAccel: 700, runMax: 110 });
        balls = [bd({ x: 120, y: gy() - 120, w: 10, h: 10 }, "#ef476f", { bounce: 0.85 }, true)];
        bd({ x: 100, y: gy() - 20, w: 14, h: 14 }, "#a98467", { pushable: true, mass: 0.5, friction: 500 });
        bd({ x: 128, y: gy() - 20, w: 14, h: 14 }, "#a98467", { pushable: true, mass: 0.5, friction: 500 });
        controls.make();
      },
      exit() { controls.dispose(); },
      update(dt) {
        controls.layout();
        ground.y = gy(); plank.y = gy() - 70; mover.y = gy() - 40;
        if (mover.x > 290) mover.vx = -40; else if (mover.x < 230) mover.vx = 40;
        ctl.move(keys.joystick().dx); if (jumpPressed()) ctl.jump();
        ctl.update(dt); p.step(dt);
        for (const e of [me, ...balls]) if (e.y > view.viewH + 40) { e.x = 40; e.y = gy() - 120; e.vx = e.vy = 0; }
        status = `ground ${me.contacts.ground ? "yes" : "no"}  vx ${Math.round(me.vx)}  vy ${Math.round(me.vy)}`;
      },
      draw() {
        w.draw(ctx, { x: -ox(), y: 0 });
        note(L("Salto con coyote y buffer, rampa, plataforma de un solo sentido y móvil, pelota que rebota, cajas empujables", "Jump with coyote and buffer, slope, one-way and moving platforms, bouncing ball, pushable boxes"), 28);
        txt(status, 12, 62, { font: "11px monospace" });
        controls.draw();
      },
    });
  }

  // ---------- Rigid physics ----------
  {
    let rw, bodies, ground, joint, held, wasDown;
    const mkBody = (b, w, h, color, round) => { const e = { w, h, color, round, body: b }; bodies.push(e); rw.attach(b, e); return e; };
    const build = () => {
      rw = rigidWorld({ pixelsPerMeter: 32 }); bodies = []; joint = null; held = null;
      const W0 = view.viewW, H0 = view.viewH;
      ground = rw.box(W0 / 2, H0 - 10, W0 * 2, 20, { type: "static" });
      mkBody(ground, W0 * 2, 20, "#3b4a6b");
      for (let i = 0; i < 5; i++) mkBody(rw.box(W0 * 0.25, H0 - 20 - 14 - i * 28, 28, 28, { friction: 0.6 }), 28, 28, i % 2 ? "#ef476f" : "#ffd166");
      const plank = rw.box(W0 * 0.65, H0 - 60, 140, 8, { density: 1 }), pivot = rw.box(W0 * 0.65, H0 - 45, 8, 30, { type: "static" });
      mkBody(pivot, 8, 30, "#888"); mkBody(plank, 140, 8, "#7bdff2");
      rw.joint.revolute(pivot, plank, { x: W0 * 0.65, y: H0 - 60 }, { enableLimit: true, lowerAngle: -0.4, upperAngle: 0.4 });
      mkBody(rw.circle(W0 * 0.65 - 55, H0 - 90, 10, { restitution: 0.3 }), 20, 20, "#06d6a0", true);
    };
    const pick = (x, y) => [...bodies].reverse().find((e) => e.body.isDynamic() && Math.hypot(x - e.body.x, y - e.body.y) < Math.max(e.w, e.h) / 2 + 2);
    tile("rigid", "Física rígida", "Rigid physics", {
      enter: build,
      exit() { held = null; },
      update(dt) {
        const q = keys.pointer;
        if (q?.pressed && !wasDown) { const e = pick(q.x, q.y); if (e) { held = e; joint = rw.joint.mouse(ground, e.body, { x: q.x, y: q.y }); } }
        if (q?.pressed && joint) joint.moveTo(q.x, q.y);
        if (!q?.pressed && joint) { rw.world.destroyJoint(joint); joint = null; }
        wasDown = !!q?.pressed;
        if (keys.pressed("ok") && ["remote", "keyboard", "gamepad"].includes(keys.source)) build();
        rw.step(dt);
      },
      draw() {
        rw.sync(rw.alpha);
        for (const e of bodies) {
          ctx.save(); ctx.translate(e.body.x, e.body.y); ctx.rotate(e.body.angle); ctx.fillStyle = e === held ? "#fff" : e.color;
          if (e.round) { ctx.beginPath(); ctx.arc(0, 0, e.w / 2, 0, Math.PI * 2); ctx.fill(); } else ctx.fillRect(-e.w / 2, -e.h / 2, e.w, e.h);
          ctx.restore();
        }
        note(L("Pila de cajas, balancín con bisagra, arrastra con el dedo o el ratón (unión de ratón); OK reinicia", "Box stack, hinged seesaw, drag with a finger or the mouse (mouse joint); OK resets"));
      },
    });
  }

  // ---------- Tiled ----------
  {
    let map, p, me, ctl, loading = false, failed = "", coins = [], got = 0, goal = null, won = false, controls = pad(), cam = camera();
    const spawn = () => { me.x = 24; me.y = 120; me.vx = me.vy = 0; };
    tile("tiled", "Tiled", "Tiled", {
      async enter() {
        controls.make();
        if (!map && !loading) {
          loading = true;
          try {
            map = await loadTiled("assets/map.json");
            p = physics(map.world, { gravity: { x: 0, y: 900 } });
            me = map.world.add({ x: 24, y: 120, w: 12, h: 14, vx: 0, vy: 0, layer: "objects", z: 1, solid: true, group: "player", collidesWith: ["solid"], collider: box({}), body: { type: "dynamic", friction: 900, maxSpeed: { x: 100 } } });
            me.sprite = rectSprite(me, "#ffd166");
            ctl = controller(me, { jumpSpeed: 330, runAccel: 700, runMax: 100 });
            coins = map.objects.filter((o) => o.type === "coin").map((o) => ({ ...o, taken: false }));
            goal = map.objects.find((o) => o.type === "goal");
          } catch (err) { failed = String(err.message || err); }
        }
        if (map) { got = 0; won = false; coins.forEach((c) => { c.taken = false; }); spawn(); }
      },
      exit() { controls.dispose(); },
      update(dt) {
        controls.layout();
        if (!map) return;
        map.update(dt);
        ctl.move(keys.joystick().dx); if (jumpPressed()) ctl.jump();
        ctl.update(dt); p.step(dt);
        if (me.y > map.height + 60) spawn();
        for (const c of coins) if (!c.taken && overlaps(me, c)) { c.taken = true; got++; }
        if (goal && overlaps(me, goal)) won = true;
        cam.x = Math.max(0, Math.min(me.x + me.w / 2 - view.viewW / 2, map.width - view.viewW));
      },
      draw() {
        if (!map) { txt(failed ? "error: " + failed : L("Cargando mapa...", "Loading map..."), 12, 40, { maxWidth: view.viewW - 24 }); return; }
        const oy = Math.max(30, Math.floor((view.viewH - map.height) / 2));
        ctx.save(); ctx.translate(0, oy);
        ctx.fillStyle = "#1f2a44"; ctx.fillRect(0, 0, view.viewW, map.height);
        map.draw(ctx, { x: cam.x, y: 0, w: view.viewW, h: map.height });
        ctx.translate(-cam.x, 0);
        for (const c of coins) if (!c.taken) { ctx.fillStyle = "#ffd166"; ctx.beginPath(); ctx.arc(c.x + 4, c.y + 4, 4, 0, Math.PI * 2); ctx.fill(); }
        if (goal) { ctx.fillStyle = won ? "#06d6a0" : "#ef476f"; ctx.fillRect(goal.x, goal.y, goal.w, goal.h); }
        ctx.restore();
        note(`${L("Mapa estilo Tiled: sólido, un solo sentido, rampa, azulejo animado", "Tiled-style map: solid, one-way, slope, animated tile")}  -  ${L("Monedas", "Coins")} ${got}/${coins.length}${won ? "  " + L("Meta", "Goal") + "!" : ""}`);
        controls.draw();
      },
    });
  }

  // ---------- Audio ----------
  {
    let aud = null, err = "", state = "";
    try { aud = audio(snd, { music: { a: "assets/track-a.ogg", b: "assets/track-b.ogg" } }); } catch (e) { err = String(e.message || e); }
    const m = mk({ anchor: "bottom", layout: "grid", columns: 2, padding: 10, gap: 6 });
    const act = (label, fn) => m.add(button(label, () => { try { fn(); state = label; } catch (e) { state = "error: " + e.message; } }));
    const sl = {};
    act(L("Música A", "Music A"), () => aud.music.play("a", { fadeMs: 300 }));
    act(L("Fundir a B", "Crossfade to B"), () => aud.music.crossfade("b", 1500));
    act(L("Fundir a A", "Crossfade to A"), () => aud.music.crossfade("a", 1500));
    act(L("Parar", "Stop"), () => aud.music.stop(500));
    act(L("Efecto", "Effect"), () => snd.play("beep"));
    for (const k of ["master", "music", "sfx"]) sl[k] = m.add(slider(L({ master: "General", music: "Música", sfx: "Efectos" }[k], { master: "Master", music: "Music", sfx: "SFX" }[k]), { min: 0, max: 1, step: 0.1, value: 1 }, (v) => aud?.setVolume(k, v)));
    aud?.ready.then(() => { for (const k in sl) sl[k].value = aud.volumes[k]; });
    tile("audio", "Audio", "Audio", {
      menu: m,
      exit() { aud?.music.stop(); },
      draw() {
        note(err ? "error: " + err : `${L("Pista", "Track")}: ${aud?.music.name ?? "-"}  ${aud?.music.playing ? L("sonando", "playing") : ""}  ${state}`);
        note(L("Los volúmenes se guardan y vuelven al reabrir", "Volumes are saved and come back on reopen"), 46);
      },
    });
  }

  // ---------- Achievements ----------
  {
    const ach = achievements({
      first: { title: { es: "Primer clic", en: "First click" }, description: { es: "Desbloquea el primero", en: "Unlock the first one" } },
      ten: { title: { es: "Diez clics", en: "Ten clicks" }, description: { es: "Suma diez", en: "Add up ten" }, goal: 10 },
      secret: { title: { es: "Secreto", en: "Secret" }, description: { es: "Lo encontraste", en: "You found it" }, hidden: true },
    }, { storageKey: "enginecheck.ach" });
    const toast = achievementToast(ach, { style: theme() });
    let clicks = 0, showList = false, listMenu = null;
    const m = mk({ anchor: "bottom", layout: "grid", columns: 2, padding: 10, gap: 6 });
    m.add(button(L("Desbloquear primero", "Unlock first"), () => safe(ach.unlock("first"))));
    m.add(button(L("Sumar clic", "Add click"), () => safe(ach.progress("ten", ++clicks))));
    m.add(button(L("Desbloquear secreto", "Unlock secret"), () => safe(ach.unlock("secret"))));
    m.add(button(L("Ver lista", "Show list"), () => { listMenu = achievementsMenu(ach, { fit: view, style: theme(), onBack: () => { showList = false; listMenu.dispose(); } }); showList = true; }));
    tile("achievements", "Logros", "Achievements", {
      menu: { update: (dt) => (showList ? listMenu : m).update(dt), draw: (c, a, b) => (showList ? listMenu : m).draw(c, a, b), handle: (e) => (showList ? listMenu : m).handle(e) },
      back() { if (!showList) return false; showList = false; listMenu.dispose(); return true; },
      update(dt) { toast.update(dt); },
      draw() { if (!showList) note(L("Los logros se guardan (y se sincronizan) en kino.storage", "Achievements are kept (and synced) in kino.storage")); },
      late() { toast.draw(ctx, view.viewW); },
    });
  }

  // ---------- Path finding ----------
  {
    const MAP = ["................", ".######..#####..", ".#............#.", ".#.##########.#.", ".#.#........#.#.", ".#.#.######.#.#.", "...#.#....#.#...", ".###.#.##.#.###.", "......#..#......", ".######..######."];
    const C = MAP[0].length, R = MAP.length;
    const g = pathGrid(C, R, (c, r) => MAP[r][c] !== "#");
    let cur, pl, path, ff, foe, acc, lastCell;
    const cell = () => Math.max(8, Math.min(Math.floor((view.viewW - 24) / C), Math.floor((view.viewH - 80) / R)));
    const org = () => ({ x: Math.floor((view.viewW - C * cell()) / 2), y: 48 });
    const replan = () => { path = astar(g, { c: Math.round(pl.c), r: Math.round(pl.r) }, cur) || []; };
    const clickAt = (e) => { const o = org(), s = cell(), q = toL(e), c = Math.floor((q.x - o.x) / s), r = Math.floor((q.y - o.y) / s); if (c >= 0 && r >= 0 && c < C && r < R&& MAP[r][c] !== "#") { cur = { c, r }; replan(); } };
    tile("path", "Rutas", "Path", {
      enter() { cur = { c: 14, r: 8 }; pl = { c: 0, r: 0 }; foe = { c: 15, r: 9 }; acc = 0; lastCell = ""; replan(); },
      input(e) {
        if (e.type === "tap") return clickAt(e);
        if (e.type !== "down") return;
        const d = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[e.key];
        if (d) { cur = { c: Math.max(0, Math.min(C - 1, cur.c + d[0])), r: Math.max(0, Math.min(R - 1, cur.r + d[1])) }; }
        else if (e.key === "ok" || e.key === "a") replan();
      },
      update(dt) {
        const s = dt / 1000;
        if (path.length > 1) { const n = path[1], dx = n.c - pl.c, dy = n.r - pl.r, d = Math.hypot(dx, dy), step = 5 * s; if (d <= step) { pl.c = n.c; pl.r = n.r; path = path.slice(1); } else { pl.c += (dx / d) * step; pl.r += (dy / d) * step; } }
        const pc = `${Math.round(pl.c)},${Math.round(pl.r)}`;
        if (pc !== lastCell) { lastCell = pc; ff = flowField(g, { c: Math.round(pl.c), r: Math.round(pl.r) }, { into: ff }); }
        acc += dt;
        if (acc > 220 && ff) { acc = 0; const i = ff.index(foe.c, foe.r); foe = { c: foe.c + ff.dx[i], r: foe.r + ff.dy[i] }; }
      },
      draw() {
        const o = org(), s = cell();
        for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { ctx.fillStyle = MAP[r][c] === "#" ? "#3b4a6b" : "#1f2a44"; ctx.fillRect(o.x + c * s, o.y + r * s, s - 1, s - 1); }
        ctx.fillStyle = "#06d6a066"; for (const n of path) ctx.fillRect(o.x + n.c * s + s / 4, o.y + n.r * s + s / 4, s / 2, s / 2);
        ctx.strokeStyle = "#ffd166"; ctx.strokeRect(o.x + cur.c * s, o.y + cur.r * s, s - 1, s - 1);
        ctx.fillStyle = "#ffd166"; ctx.fillRect(o.x + pl.c * s + 2, o.y + pl.r * s + 2, s - 5, s - 5);
        ctx.fillStyle = "#ef476f"; ctx.fillRect(o.x + foe.c * s + 2, o.y + foe.r * s + 2, s - 5, s - 5);
        note(L("Flechas o toque eligen la celda; OK o toque calcula la ruta (A*). El rojo te persigue con un campo de flujo", "Arrows or tap pick the cell; OK or tap plans the path (A*). The red one chases you with a flow field"));
      },
    });
  }

  // ---------- Post-processing ----------
  {
    const names = ["crt", "scanlines", "vignette", "bloom", "lights"], on = { crt: false, scanlines: false, vignette: false, bloom: false, lights: false };
    let fx = null, t0 = 0, light = null, lastW = 0, lastH = 0;
    const rebuild = () => {
      fx?.destroy();
      fx = postfx(canvas, { effects: names.filter((n) => on[n]), layout: view });
      light = on.lights ? fx.lights.add({ x: 100, y: 100, radius: 120, color: "#ffcc88" }) : null;
      hooks.afterDraw = () => fx.render();
    };
    const m = mk({ anchor: "bottom", layout: "grid", columns: 3, padding: 10, gap: 6 });
    for (const n of names) m.add(toggle(n, false, (v) => { on[n] = v; rebuild(); }));
    tile("postfx", "Posproceso", "Post-processing", {
      menu: m,
      enter() { rebuild(); },
      exit() { fx?.destroy(); fx = null; hooks.afterDraw = null; },
      update(dt) {
        t0 += dt;
        if (light) { light.x = view.viewW / 2 + Math.cos(t0 / 700) * 120; light.y = view.viewH / 2 + Math.sin(t0 / 900) * 50; }
        if (fx?.available && (canvas.width !== lastW || canvas.height !== lastH)) { lastW = canvas.width; lastH = canvas.height; fx.resize(); }
      },
      draw() {
        for (let i = 0; i < 6; i++) { ctx.fillStyle = ["#ef476f", "#ffd166", "#06d6a0", "#118ab2", "#fff", "#9b5de5"][i]; const a = t0 / 800 + i; ctx.fillRect(view.viewW / 2 + Math.cos(a) * 90 - 14, view.viewH / 2 + Math.sin(a * 1.3) * 40 - 14, 28, 28); }
        note(`available: ${fx?.available}${fx?.error ? "  " + fx.error : ""}`);
        note(L("Efectos opcionales con WebGL; sin WebGL el lienzo 2D sigue visible", "Optional WebGL effects; without WebGL the 2D canvas stays visible"), 46);
      },
    });
  }

  // ---------- Debug tools ----------
  {
    let w, p, me, ov, fps, down = 0, shown = false;
    const gy = () => view.viewH - 40;
    const m = mk({ anchor: "bottom", layout: "row", padding: 10 });
    const tg = m.add(toggle(L("Superposición de depuración", "Debug overlay"), false, (v) => { if (ov) ov.visible = v; }));
    const flip = () => { ov.toggle(); tg.value = ov.visible; };
    const onKey = (e) => { if (shown && e.code === "F3" && ov?.onKey("F3")) { tg.value = ov.visible; e.preventDefault(); } };
    document.addEventListener("keydown", onKey);
    tile("debug", "Depuración", "Debug", {
      menu: m,
      enter() {
        shown = true; fps = fpsMeter(); const cam = camera();
        w = world({ layers: [{ name: "main", order: 1 }] }); p = physics(w, { gravity: { x: 0, y: 700 } });
        add(w, { x: 0, y: gy(), w: 2000, h: 40, solid: true, group: "g", collidesWith: ["b"], collider: box({}) }, "#3b4a6b");
        for (let i = 0; i < 3; i++) add(w, { x: 80 + i * 70, y: 40, w: 20, h: 20, vx: 0, vy: 0, solid: true, group: "b", collidesWith: ["g", "b"], collider: box({}), body: { type: "dynamic", bounce: 0.6 } }, "#ffd166");
        add(w, { x: 300, y: gy() - 30, w: 40, h: 30, trigger: true, group: "t", collidesWith: ["b"], collider: box({}) }, "#fd44");
        ov = debugOverlay({ world: w, physics: p, pointers: ptrs, camera: cam, fps }); tg.value = false;
      },
      exit() { shown = false; },
      input(e) {
        if (e.type === "down" && e.key === "ok") down = performance.now();
        if (e.type === "up" && e.key === "ok" && down && performance.now() - down > 600) { flip(); down = 0; }
      },
      update(dt) { fps.frame(dt); p.step(dt); for (const e of w.colliders()) if (e.body && e.y > view.viewH + 20) { e.y = 0; e.vy = 0; } },
      draw() {
        w.draw(ctx, { x: 0, y: 0 }); ov.draw(ctx);
        note(L("F3 o mantener OK 0,6 s alterna la superposición; abajo, su interruptor", "F3 or holding OK for 0.6 s toggles the overlay; below, its switch"));
      },
    });
  }

  // ---------- Storage probe ----------
  {
    // Read once per launch, before anything is written, so a reopen shows what survived.
    const num = (v) => (v == null ? null : Number(v));
    let prevLs = null, prevSs = null, lsRound = false, cookie = false, idbMain = "-", cachesState = "-", workerPrev = "...";
    try { prevLs = num(localStorage.getItem("enginecheck.ls")); localStorage.setItem("enginecheck.ls", String((prevLs || 0) + 1)); lsRound = localStorage.getItem("enginecheck.ls") === String((prevLs || 0) + 1); } catch (e) { prevLs = "error: " + e.message; }
    try { prevSs = sessionStorage.getItem("enginecheck.ss"); sessionStorage.setItem("enginecheck.ss", "x"); } catch (e) { prevSs = "error: " + e.message; }
    try { document.cookie = "ec=1; path=/"; cookie = document.cookie.includes("ec=1"); } catch { cookie = false; }
    idbMain = typeof indexedDB === "undefined" || !indexedDB ? "absent" : "present";
    cachesState = typeof caches === "undefined" ? "absent" : "present";
    const src = `const q = (v) => { try { const r = indexedDB.open("enginecheck", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onerror = () => postMessage("error: " + (r.error && r.error.message)); r.onsuccess = () => { const db = r.result, tx = db.transaction("s", "readwrite"), st = tx.objectStore("s"); const g = st.get("k"); g.onsuccess = () => { st.put(String(Date.now()), "k"); tx.oncomplete = () => postMessage(g.result == null ? null : String(g.result)); }; tx.onerror = () => postMessage("error: tx"); }; } catch (e) { postMessage("error: " + e.message); } }; q();`;
    try {
      const wk = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      wk.onmessage = (e) => { workerPrev = e.data === null ? "none" : String(e.data); wk.terminate(); };
      wk.onerror = () => { workerPrev = "error"; };
      setTimeout(() => { if (workerPrev === "...") workerPrev = "timeout"; }, 3000);
    } catch (e) { workerPrev = "error: " + e.message; }
    const row = (label, value, good, hint) => ({ label, value: String(value), good, hint });
    tile("storage", "Almacenamiento", "Storage", {
      draw() {
        const rows = [
          row("localStorage", `${L("antes", "before")} ${prevLs}  round trip ${lsRound}`, lsRound, L("debe sobrevivir al reabrir (sube 1 por arranque)", "must survive reopen (counts +1 per launch)")),
          row("sessionStorage", `${L("antes", "before")} ${prevSs}`, prevSs === null, L("debe ser null tras reabrir", "must be null after reopen")),
          row("indexedDB (main)", idbMain, idbMain === "absent", L("ausente en el marco principal", "absent in the main frame")),
          row("caches (main)", cachesState, cachesState === "absent", L("ausente", "absent")),
          row("document.cookie", cookie ? "set/get ok" : "off", !cookie, L("sin cookies en el marco principal", "no cookies in the main frame")),
          row("Worker indexedDB", `${L("antes", "before")} ${workerPrev}`, workerPrev === "none" || workerPrev.startsWith("error") || workerPrev === "timeout", L("tras reabrir debe decir none", "after reopen it must say none")),
        ];
        rows.forEach((r, i) => { txt(`${r.label}: ${r.value}`, 12, 32 + i * 34, { font: "12px monospace", color: r.good ? "#5be37d" : "#ff5252", maxWidth: view.viewW - 24 }); txt(r.hint, 12, 46 + i * 34, { font: "10px sans-serif", color: "#9ab", maxWidth: view.viewW - 24 }); });
      },
    });
  }

  // ---------- Motion sensors: readout, a dot moved by tilt, a shake counter ----------
  {
    let tl, offShake, last = {}, shakes = 0, started = "";
    const dot = { x: 0, y: 0 };
    const m = mk({ anchor: "bottom", layout: "row", padding: 10 });
    m.add(button(L("Calibrar", "Calibrate"), () => { tl?.calibrate(); dot.x = view.viewW / 2; dot.y = view.viewH / 2; }));
    m.add(button(L("Reiniciar sacudidas", "Reset shakes"), () => { shakes = 0; }));
    const off = { fn: null };
    const f = (v, n = 2) => (typeof v === "number" ? v.toFixed(n) : "-");
    const v3 = (o) => (o ? `${f(o.x)} ${f(o.y)} ${f(o.z)}` : "-");
    tile("motion2", "Sensores", "Sensors", {
      menu: m,
      enter() {
        last = {}; shakes = 0; dot.x = view.viewW / 2; dot.y = view.viewH / 2;
        tl = tilt({}); offShake = shake({}, () => { shakes++; });
        off.fn = kino.motion.on((e) => { last = e; });
        // The helpers ask for tilt and accel; the readout also wants the gyro, and the last start wins, so it names all three.
        safe(kino.motion.start({ rate: "game", kinds: ["gyro", "accel", "tilt"] })).then((r) => { started = typeof r === "string" ? r : JSON.stringify(r); });
      },
      exit() { tl?.dispose(); offShake?.(); off.fn?.(); tl = offShake = null; },
      update(dt) {
        if (!tl) return;
        dot.x = Math.max(8, Math.min(view.viewW - 8, dot.x + tl.dx * 160 * (dt / 1000)));
        dot.y = Math.max(60, Math.min(view.viewH - 80, dot.y + tl.dy * 160 * (dt / 1000)));
      },
      draw() {
        const av = kino.motion.available || {};
        [`available gyro ${av.gyro} accel ${av.accel} tilt ${av.tilt}   start ${started || "-"}`, `gyro rad/s  ${v3(last.gyro)}`, `accel m/s2  ${v3(last.accel)}`,
          `tilt deg    pitch ${f(last.tilt?.pitch, 1)} roll ${f(last.tilt?.roll, 1)}   dx ${f(tl?.dx)} dy ${f(tl?.dy)}`]
          .forEach((s, i) => txt(s, 12, 28 + i * 16, { font: "11px monospace", maxWidth: view.viewW - 24 }));
        txt(`${L("Sacudidas", "Shakes")}: ${shakes}`, view.viewW - 12, 28, { align: "right", color: "#ffd166" });
        ctx.fillStyle = tl?.active ? "#ffd166" : "#7bdff2"; ctx.beginPath(); ctx.arc(dot.x, dot.y, 8, 0, Math.PI * 2); ctx.fill();
        txt(L("Inclina el aparato para mover el punto; sacúdelo para contar", "Tilt the device to move the dot; shake it to count"), 12, view.viewH - 76, { font: "11px sans-serif", maxWidth: view.viewW - 24, color: "#9ab" });
      },
    });
  }

  // ---------- Text prompt: kit textField -> kino.app.prompt ----------
  {
    const replies = {};
    const fields = [["text", L("Texto", "Text"), L("Escribe algo", "Type something")], ["number", L("Número", "Number"), "42"], ["code", L("Código", "Code"), "ABC123"]];
    const m = mk({ anchor: "center" });
    for (const [kind, name, hint] of fields) m.add(textField(name, { kind, hint, maxLength: 20 }, (v) => { replies[kind] = v; }));
    tile("prompt", "Texto", "Text input", {
      menu: m,
      draw() {
        txt(L("OK o toque en un campo abre el diálogo de Kino", "OK or a tap on a field opens Kino's dialog"), 12, 28, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
        fields.forEach(([kind], i) => txt(`${kind}: ${replies[kind] === undefined ? "-" : JSON.stringify(replies[kind])}`, 12, view.viewH - 70 + i * 16, { font: "12px monospace", color: "#ffd166" }));
      },
    });
  }

  // ---------- Open a title: kino.app.go ----------
  {
    let said = "";
    const go = (name, arg) => async () => { said = `${name}: ${JSON.stringify(await safe(kino.app.go(arg)))}`; };
    const m = mk({ anchor: "center" });
    m.add(button(L("Buscar \"Matrix\"", "Search \"Matrix\""), go("search", { search: { q: "Matrix", scope: "all" } })));
    m.add(button(L("Forma inválida", "Invalid shape"), go("invalid", { search: { query: 42 }, bogus: true })));
    tile("go", "Abrir título", "Open a title", {
      menu: m,
      draw() {
        txt(L("Kino abre su página y pausa el juego; la forma inválida debe mostrar un error", "Kino opens its own page and pauses the game; the invalid shape must show an error"), 12, 28, { font: "11px sans-serif", maxWidth: view.viewW - 24 });
        txt(said, 12, view.viewH - 40, { font: "11px monospace", maxWidth: view.viewW - 24, color: said.includes("error") ? "#ff5252" : "#5be37d" });
      },
    });
  }
}
