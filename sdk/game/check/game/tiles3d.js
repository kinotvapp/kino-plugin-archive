// Engine check page, 3D: three.js (vendored in lib/, reached through the page's import map, no CDN: the page is offline)
// loads the glTF model made by make-model.mjs and draws it into its own WebGL canvas, copied onto the 2D canvas each
// frame. three is imported on first entry, so the other tiles never parse it.

export function threeTile({ tile, txt, view, ctx, keys, ptrs, L }) {
  let T = null, renderer = null, scene, cam, model, status = "-", loading = false, info = "";
  let yaw = 0.6, pitch = 0.3, spin = true, drag = null, frames = 0, since = 0, fps = 0;

  const load = async () => {
    loading = true; status = L("cargando three.js...", "loading three.js...");
    try {
      const [three, { GLTFLoader }] = await Promise.all([import("three"), import("three/addons/loaders/GLTFLoader.js")]);
      T = three;
      // preserveDrawingBuffer: the frame is read back by drawImage after render.
      renderer = new T.WebGLRenderer({ canvas: document.createElement("canvas"), antialias: true, preserveDrawingBuffer: true });
      scene = new T.Scene(); scene.background = new T.Color(0x141a2b);
      cam = new T.PerspectiveCamera(45, 16 / 9, 0.1, 50); cam.position.set(0, 0.7, 4.4); cam.lookAt(0, 0.35, 0);
      scene.add(new T.HemisphereLight(0xffffff, 0x334455, 1.4));
      const sun = new T.DirectionalLight(0xffffff, 2.2); sun.position.set(3, 5, 4); scene.add(sun);
      model = (await new GLTFLoader().loadAsync("assets/model.glb")).scene;
      scene.add(model);
      let tris = 0;
      model.traverse((o) => { if (o.isMesh) tris += o.geometry.index.count / 3; });
      info = `three r${T.REVISION} ${renderer.capabilities.isWebGL2 ? "WebGL2" : "WebGL1"}, model.glb ${tris} tris`;
      status = "ok";
      // Decoders (Draco, KTX2) run in blob: workers: show that one starts and answers here.
      const w = new Worker(URL.createObjectURL(new Blob(["postMessage(6 * 7)"], { type: "text/javascript" })));
      w.onmessage = (e) => { info += e.data === 42 ? ", blob worker ok" : ", blob worker bad answer"; w.terminate(); };
      w.onerror = () => { info += ", blob worker error"; };
    } catch (e) { status = "error: " + (e?.message || e); }
    loading = false;
  };

  tile("three", "3D (three.js)", "3D (three.js)", {
    enter() { if (!renderer && !loading) load(); frames = 0; since = performance.now(); },
    exit() { drag = null; },
    update(dt) {
      const s = 0.0022 * dt, held = (k) => keys.held(k);
      if (held("left")) yaw -= s; if (held("right")) yaw += s;
      if (held("up")) pitch -= s; if (held("down")) pitch += s;
      if (keys.pressed("ok")) spin = !spin;
      if (spin && !held("left") && !held("right") && !drag) yaw += 0.0006 * dt;
      // Touch or mouse drag rotates: the first pressed pointer, followed frame to frame.
      const p = [...ptrs.map.values()].find((q) => q.pressed);
      if (!p) drag = null;
      else if (!drag || drag.id !== p.id) drag = { id: p.id, x: p.x, y: p.y };
      else { yaw += (p.x - drag.x) * 0.012; pitch += (p.y - drag.y) * 0.012; drag.x = p.x; drag.y = p.y; }
      pitch = Math.max(-1.2, Math.min(1.2, pitch));
    },
    draw() {
      if (renderer && model) {
        // Render at the canvas's pixel size, capped for TV boxes.
        const w = Math.min(1280, view.viewW * view.scale), h = Math.round((w * view.viewH) / view.viewW);
        const size = renderer.getSize(new T.Vector2());
        if (size.x !== w || size.y !== h) { renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
        model.rotation.set(pitch, yaw, 0);
        renderer.render(scene, cam);
        ctx.drawImage(renderer.domElement, 0, 0, view.viewW, view.viewH);
        frames++;
        const now = performance.now();
        if (now - since >= 1000) { fps = Math.round((frames * 1000) / (now - since)); frames = 0; since = now; }
      }
      const bad = status.startsWith("error");
      txt(status === "ok" ? `${fps} FPS  ${info}` : status, 12, 28, { font: "11px monospace", maxWidth: view.viewW - 24, color: bad ? "#ff5252" : "#5be37d" });
      txt(L("Cruceta o arrastrar: girar. OK: giro automático", "D-pad or drag: rotate. OK: auto spin") + (spin ? " (on)" : " (off)"), 12, view.viewH - 18, { font: "11px sans-serif", color: "#ffd166" });
    },
  });
}
