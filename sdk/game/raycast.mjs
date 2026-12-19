// First-person grid raycasting for Kino canvas games (MIT, no dependencies), in the style of early 90s shooters: a grid
// map built in plain code (string rows + legend, or a numeric 2D array; Tiled is only a converter, `fromTiled`), DDA per
// screen column, textured walls with side shading, flat or textured floor/ceiling, distance fog, sliding doors, billboard
// sprites clipped by a per-column depth buffer, radius collision with wall sliding, stick/key turning and mouse look.
// Opt-in: games made with `init --kind game --with raycast` carry it; import it as "./kit/raycast.mjs" (index.mjs never does).
// Units: one map cell = 1; the map's y grows down (row index); angles in RADIANS, 0 = east (+x), growing turns right;
// `fov` in degrees. Every frame is drawn into ONE ImageData at the internal resolution (default 320x200) and scaled crisp
// to the canvas: lower it with `resolution(w, h)` on slow devices. Textures are pixel arrays ({ w, h, px: Uint32Array },
// little-endian RGBA like ImageData): `makeTexture` for procedural ones, `textureFrom` / `sheetTextures` from images.

const DEG = Math.PI / 180, EPS = 1e-6, FLAT = 0xff808080, ID_MASK = 0x0fffffff, NONE = {};
const MAX_LOOK = 400; // CSS px of captured mouse motion kept between control() calls: no spin after a pause or skipped frames

/** A packed pixel (the layout of ImageData read as a Uint32Array on little-endian devices). */
export const rgba = (r, g, b, a = 255) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;

/** "#rgb", "#rrggbb" or a packed rgba() int. */
export function parseColor(c) {
  if (typeof c === "number") return c >>> 0;
  let h = String(c).replace("#", "");
  if (h.length === 3) h = h.replace(/./g, "$&$&");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error("raycast: colour must be #rgb, #rrggbb or rgba(): " + c);
  const n = parseInt(h, 16);
  return rgba(n >> 16, (n >> 8) & 255, n & 255);
}

/** A procedural texture: fn(x, y) -> packed pixel (rgba()). */
export function makeTexture(w, h, fn) {
  const px = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = fn(x, y) >>> 0;
  return { w, h, px };
}

const defaultCanvas = (w, h) => { const c = globalThis.OffscreenCanvas ? new OffscreenCanvas(w, h) : document.createElement("canvas"); c.width = w; c.height = h; return c; };
const readBack = (canvas, w, h) => ({ w, h, px: new Uint32Array(canvas.getContext("2d").getImageData(0, 0, w, h).data.buffer.slice(0)) });

/** A texture from a loaded image or canvas. o: { makeCanvas(w, h) }. */
export function textureFrom(image, o = {}) {
  const w = image.width, h = image.height, c = (o.makeCanvas || defaultCanvas)(w, h);
  c.getContext("2d").drawImage(image, 0, 0);
  return readBack(c, w, h);
}

/**
 * One texture per frame of a kit Sheet (trimmed and rotated frames are restored). o: { makeCanvas(w, h), firstId = 0 }:
 * frame i lands at index firstId + i, so `textures: sheetTextures(tiles, { firstId: fromTiled(json).firstgid })` lines
 * the frames up with Tiled gids.
 */
export function sheetTextures(sheet, o = {}) {
  const out = new Array(o.firstId || 0);
  return out.concat(sheet.frames.map((f, i) => {
    const c = (o.makeCanvas || defaultCanvas)(f.sourceW, f.sourceH), ctx = c.getContext("2d");
    ctx.clearRect(0, 0, f.sourceW, f.sourceH);
    sheet.drawFrame(ctx, i, 0, 0, { flipX: false, flipY: false, alpha: 1, originX: 0, originY: 0, scale: 1 });
    return readBack(c, f.sourceW, f.sourceH);
  }));
}

// A door ray test inside cell (mx, my) between ray params tIn..tOut. The door is a plane through the cell's middle; opening,
// its panel slides toward the higher coordinate, so the gap opens at the lower one: in world terms the panel covers
// [amount, 1) of the cell, the same side from both views. Its texture rides with the panel and is unmirrored like walls.
function doorHit(d, mx, my, px, py, rdx, rdy, tIn, tOut, out) {
  const vert = d.vertical, r = vert ? rdx : rdy;
  if (r === 0) return false;
  const t = ((vert ? mx : my) + 0.5 - (vert ? px : py)) / r;
  if (t < tIn || t > tOut) return false;
  const w = vert ? py + t * rdy : px + t * rdx, u = w - (vert ? my : mx);
  if (u < d.amount || u >= 1) return false;
  const p = u - d.amount;
  out.hit = true; out.dist = t; out.side = vert ? 0 : 1; out.mapX = mx; out.mapY = my; out.tex = d.tex; out.u = (vert ? rdx < 0 : rdy > 0) ? 1 - p : p;
  out.door = d; out.edge = false; out.x = px + t * rdx; out.y = py + t * rdy;
  return true;
}

/**
 * DDA from (px, py) along (rdx, rdy) through a grid { cols, rows, cells, doorCells, edge }. `dist` is in units of the ray
 * vector (the perpendicular depth for a camera-plane ray, euclidean for a unit vector). Leaving the map hits its edge.
 * out: { hit, dist, side (0: x side, 1: y side), mapX, mapY, tex, u (0..1 across the wall, left to right), door, edge, x, y }.
 */
export function castRay(g, px, py, rdx, rdy, out = {}, maxDist = Infinity) {
  const { cols, rows, cells, doorCells } = g;
  let mx = Math.floor(px), my = Math.floor(py);
  const ddx = rdx === 0 ? 1e30 : Math.abs(1 / rdx), ddy = rdy === 0 ? 1e30 : Math.abs(1 / rdy);
  const sx = rdx < 0 ? -1 : 1, sy = rdy < 0 ? -1 : 1;
  let tx = (rdx < 0 ? px - mx : mx + 1 - px) * ddx, ty = (rdy < 0 ? py - my : my + 1 - py) * ddy, t = 0, side = 0;
  out.hit = false; out.door = null; out.edge = false; out.dist = maxDist;
  if (mx < 0 || my < 0 || mx >= cols || my >= rows) { // starting outside the map: the outside is solid
    out.hit = true; out.dist = 0; out.side = 0; out.mapX = mx; out.mapY = my; out.tex = g.edge; out.u = 0; out.edge = true; out.x = px; out.y = py;
    return out;
  }
  const d0 = doorCells[my * cols + mx]; // a door in the start cell (standing in an open doorway)
  if (d0 && doorHit(d0, mx, my, px, py, rdx, rdy, 0, Math.min(tx, ty, maxDist), out)) return out;
  for (;;) {
    if (tx < ty) { t = tx; tx += ddx; mx += sx; side = 0; } else { t = ty; ty += ddy; my += sy; side = 1; }
    if (t > maxDist) return out;
    const inside = mx >= 0 && my >= 0 && mx < cols && my < rows, i = my * cols + mx;
    if (inside) {
      const d = doorCells[i];
      if (d) { if (doorHit(d, mx, my, px, py, rdx, rdy, t, Math.min(tx, ty, maxDist), out)) return out; continue; }
      if (!cells[i]) continue;
    }
    const w = side === 0 ? py + t * rdy : px + t * rdx;
    let u = w - Math.floor(w);
    if ((side === 0 && rdx < 0) || (side === 1 && rdy > 0)) u = 1 - u; // keep textures unmirrored on every face
    out.hit = true; out.dist = t; out.side = side; out.mapX = mx; out.mapY = my; out.tex = inside ? cells[i] : g.edge;
    out.u = u; out.edge = !inside; out.x = px + t * rdx; out.y = py + t * rdy;
    return out;
  }
}

/** Screen column and perpendicular depth of a world point for a player { x, y, angle }; null behind the camera. */
export function projectSprite(player, fovDeg, W, sx, sy, out = {}) {
  const dx = Math.cos(player.angle), dy = Math.sin(player.angle), k = Math.tan((fovDeg * DEG) / 2);
  const rx = sx - player.x, ry = sy - player.y;
  const depth = rx * dx + ry * dy;
  if (depth <= EPS) return null;
  const lateral = (rx * -dy + ry * dx) / k; // along the camera plane, in plane units
  out.screenX = (W / 2) * (1 + lateral / depth); out.depth = depth;
  return out;
}

/**
 * Moves a circle (approximated by its bounding square) through grid g (g.solid(cx, cy)) and slides along what it hits:
 * each axis moves on its own and stops flush against a solid cell. Long moves are split so it never tunnels.
 */
function blocked(g, cx, cy, r) {
  for (let j = Math.floor(cy - r); j <= Math.floor(cy + r - EPS); j++) for (let i = Math.floor(cx - r); i <= Math.floor(cx + r - EPS); i++) if (g.solid(i, j)) return true;
  return false;
}

export function moveCircle(g, x, y, dx, dy, r, out = {}) {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 0.25)), sx = dx / n, sy = dy / n;
  for (let s = 0; s < n; s++) {
    if (sx) { const nx = x + sx; x = !blocked(g, nx, y, r) ? nx : sx > 0 ? Math.max(x, Math.floor(nx + r) - r - EPS) : Math.min(x, Math.floor(nx - r) + 1 + r + EPS); }
    if (sy) { const ny = y + sy; y = !blocked(g, x, ny, r) ? ny : sy > 0 ? Math.max(y, Math.floor(ny + r) - r - EPS) : Math.min(y, Math.floor(ny - r) + 1 + r + EPS); }
  }
  out.x = x; out.y = y;
  return out;
}

class Door {
  constructor(x, y, tex, speed = 1) { this.x = x; this.y = y; this.tex = tex; this.speed = speed; this.amount = 0; this.target = 0; this.vertical = true; }
  open() { this.target = 1; return this; }
  close() { this.target = 0; return this; }
  toggle() { this.target = this.target ? 0 : 1; return this; }
  get isOpen() { return this.amount >= 1; }
  get state() { return this.target ? (this.amount >= 1 ? "open" : "opening") : (this.amount <= 0 ? "closed" : "closing"); }
}

const props = (p) => (Array.isArray(p) ? Object.fromEntries(p.map((x) => [x.name, x.value])) : p || {});

/**
 * Tiled (.tmj/.json, orthogonal) -> raycast() options: the tile layer `layer` (default "walls", else the first tile layer)
 * gives wall texture ids = Tiled gids (flip flags dropped); objects of type/class "door" become doors (texture: property
 * `texture` or the object's gid), "spawn"/"player" the spawn (property `angle` in degrees), every other object a sprite at
 * its centre (tex = gid or property `texture`). `firstgid` (the first tileset's) aligns sheetTextures. shortcut: CSV/array tile data only and no layer groups; export with
 * "Tile Layer Format: CSV" (the default), or decode base64 yourself.
 */
export function fromTiled(json, { layer = "walls" } = {}) {
  const tw = json.tilewidth, th = json.tileheight, tl = json.layers.filter((l) => l.type === "tilelayer");
  const L = tl.find((l) => l.name === layer) || tl[0];
  if (!L || !Array.isArray(L.data)) throw new Error("raycast: the Tiled map needs a tile layer with CSV/array data");
  const map = [];
  for (let r = 0; r < L.height; r++) map.push(Array.from(L.data.slice(r * L.width, (r + 1) * L.width), (v) => (v & ID_MASK) >>> 0));
  const doors = [], sprites = [];
  let spawn = null;
  for (const og of json.layers) if (og.type === "objectgroup") for (const o of og.objects || []) {
    const type = o.type || o.class || "", p = props(o.properties), gid = (o.gid || 0) & ID_MASK, w = o.width || 0, h = o.height || 0;
    const cx = (o.x + w / 2) / tw, cy = (gid ? o.y - h / 2 : o.y + h / 2) / th; // tile objects are anchored bottom-left
    if (type === "door") doors.push({ x: Math.floor(cx), y: Math.floor(cy), tex: p.texture ?? gid, ...(p.speed ? { speed: p.speed } : {}) });
    else if (type === "spawn" || type === "player") spawn = { x: cx, y: cy, angle: (p.angle || 0) * DEG };
    else sprites.push({ x: cx, y: cy, tex: gid || p.texture || 0, type, name: o.name || "", properties: p, ...(p.radius ? { radius: p.radius } : {}) });
  }
  return { map, doors, sprites, spawn, firstgid: json.tilesets?.[0]?.firstgid ?? 1 };
}

/**
 * The raycaster. o: { map (string rows | number[][]), legend ({ ch: { wall: tex } | { door: tex, speed? } | { sprite: {...} }
 * | { spawn: true, angle? } }; "." and " " are empty, a digit not in the legend is that wall id), textures ({ id: texture }
 * or an array), doors ([{ x, y, tex, speed? }]), sprites, spawn { x, y, angle }, width = 320, height = 200 (internal
 * resolution), fov = 66, floor, ceiling (colour or texture), fog { color, start, end } | null (black = light falloff),
 * sideShade = 0.75 (y-side walls), radius = 0.25 (player), edge = 0 (texture beyond the map), canvas (offscreen, injectable), kino }.
 * A `tex` anywhere is a texture id or a texture object (registered on first use). Missing textures draw flat grey.
 * Sprites: { x, y, tex | sheet + frame | anim (AnimPlayer), scale = 1, z = 0 (cells above the floor), radius (hitScan
 * target), hidden }. Every render() writes on each sprite `depth` (distance along the view, Infinity when behind the
 * camera or hidden) and `screenX` (its centre column at the internal resolution, set only while in front).
 */
export function raycast(o = {}) {
  const textures = [null];
  const texIds = new Map();
  const texId = (t) => {
    if (!t) return 0;
    if (typeof t === "number") return t;
    let id = texIds.get(t);
    if (id === undefined) { id = textures.length; textures.push(t); texIds.set(t, id); }
    return id;
  };
  for (const [k, t] of Array.isArray(o.textures) ? o.textures.entries() : Object.entries(o.textures || {})) if (t) { textures[+k] = t; texIds.set(t, +k); }
  for (let i = 0; i < textures.length; i++) textures[i] ??= null;

  const src = o.map || [];
  if (!Array.isArray(src)) throw new Error("raycast: map must be an array of rows (strings or number arrays), e.g. [\"111\", \"1.1\", \"111\"]");
  const rows = src.length, cols = rows ? Math.max(...src.map((r) => r.length)) : 0;
  const cells = new Uint32Array(cols * rows), doorCells = new Array(cols * rows).fill(null), doors = [], sprites = [];
  let spawn = o.spawn || null;
  const legend = o.legend || {};
  const addDoor = (x, y, tex, speed) => { const d = new Door(x, y, texId(tex), speed); doorCells[y * cols + x] = d; doors.push(d); return d; };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const v = src[r][c];
    if (typeof v === "number" || v === undefined) { cells[r * cols + c] = v || 0; continue; }
    const e = Object.hasOwn(legend, v) ? legend[v] : null;
    if (!e) {
      if (v === "." || v === " ") continue;
      if (/^[1-9]$/.test(v)) { cells[r * cols + c] = +v; continue; }
      throw new Error(`raycast: unknown map character '${v}' at ${c},${r} (add it to the legend)`);
    }
    if (e.wall) cells[r * cols + c] = texId(e.wall);
    else if (e.door) addDoor(c, r, e.door, e.speed);
    else if (e.sprite) sprites.push({ ...e.sprite, x: c + 0.5, y: r + 0.5 });
    else if (e.spawn) spawn = { x: c + 0.5, y: r + 0.5, angle: e.angle || 0 };
  }
  for (const d of o.doors || []) addDoor(d.x, d.y, d.tex, d.speed);
  for (const s of o.sprites || []) sprites.push(s);

  const isWall = (x, y) => x < 0 || y < 0 || x >= cols || y >= rows || cells[y * cols + x] !== 0;
  const orient = (d) => { d.vertical = !(isWall(d.x - 1, d.y) && isWall(d.x + 1, d.y)); }; // walls left and right: the door spans x
  doors.forEach(orient);

  const kino = o.kino || globalThis.kino;
  let look = 0, touchTurn = 0;
  const offs = [
    kino?.input?.on?.((e) => { if (e.type === "move" && e.captured) look = Math.max(-MAX_LOOK, Math.min(MAX_LOOK, look + e.dx)); }),
    kino?.app?.onPause?.(() => { look = 0; touchTurn = 0; }),
  ];
  const touchLooks = [];

  let W = 0, H = 0, image = null, buf = null, canvas = o.canvas || null, octx = null;
  const hit = {}, proj = {}, mv = {}, vis = [], sheetCache = new WeakMap();
  const byDepth = (a, b) => b.depth - a.depth;
  const floorC = o.floor ?? "#3a3a3a", ceilC = o.ceiling ?? "#1c1c24";
  const flatFloor = typeof floorC !== "object" ? parseColor(floorC) : 0, flatCeil = typeof ceilC !== "object" ? parseColor(ceilC) : 0;
  const fog = o.fog ? { c: parseColor(o.fog.color ?? "#000000"), start: o.fog.start ?? 0, end: o.fog.end ?? 16 } : null;
  const fogR = fog ? fog.c & 255 : 0, fogG = fog ? (fog.c >> 8) & 255 : 0, fogB = fog ? (fog.c >> 16) & 255 : 0;
  const sideF = Math.round(256 * (o.sideShade ?? 0.75));
  const fogSpan = fog ? Math.max(EPS, fog.end - fog.start) : 1; // start === end: a hard fog wall
  const light = (d) => (fog ? Math.max(0, Math.min(256, Math.round((256 * (fog.end - d)) / fogSpan))) : 256);
  // c * f/256 + fog * (256 - f)/256 per channel; g = 256 - fog weight; alpha forced opaque.
  const shade = (c, f, g) => (((((c & 255) * f + fogR * g) >> 8) | (((((c >> 8) & 255) * f + fogG * g) >> 8) << 8) | (((((c >> 16) & 255) * f + fogB * g) >> 8) << 16) | 0xff000000) >>> 0);

  const sheetTex = (sheet) => { let t = sheetCache.get(sheet); if (!t) sheetCache.set(sheet, (t = sheetTextures(sheet, { makeCanvas: o.makeCanvas }))); return t; };
  const texOf = (s) => (s.anim ? sheetTex(s.anim.sheet)[s.anim.frame] : s.sheet ? sheetTex(s.sheet)[s.frame | 0] : typeof s.tex === "object" ? s.tex : textures[s.tex | 0]);

  const rc = {
    cols, rows, cells, doorCells, doors, sprites, textures, edge: o.edge ?? 0,
    fov: o.fov ?? 66, radius: o.radius ?? 0.25,
    player: { x: spawn?.x ?? 1.5, y: spawn?.y ?? 1.5, angle: spawn?.angle ?? 0 },
    zbuf: null, image: null,
    wall: (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows ? 0 : cells[y * cols + x]),
    /** A wall texture id or texture object, or 0 to clear; it replaces a door in that cell. */
    setWall(x, y, tex) {
      if (x < 0 || y < 0 || x >= cols || y >= rows) return;
      const i = y * cols + x, d = doorCells[i];
      if (d) { doorCells[i] = null; doors.splice(doors.indexOf(d), 1); }
      cells[i] = texId(tex);
      for (const n of doors) if (Math.abs(n.x - x) + Math.abs(n.y - y) === 1) orient(n);
    },
    door: (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows ? null : doorCells[y * cols + x]),
    /** Blocks movement: walls, the map's outside and doors that are not fully open. */
    solid(x, y) {
      if (x < 0 || y < 0 || x >= cols || y >= rows) return true;
      const i = y * cols + x;
      return cells[i] !== 0 || (doorCells[i] !== null && doorCells[i].amount < 1);
    },
    addSprite(s) { sprites.push(s); return s; },
    removeSprite(s) { const i = sprites.indexOf(s); if (i >= 0) sprites.splice(i, 1); },
    /** Moves the player by a world delta with collision and sliding. */
    move(dx, dy) { const p = rc.player; moveCircle(rc, p.x, p.y, dx, dy, rc.radius, mv); p.x = mv.x; p.y = mv.y; },
    /** Moves relative to the facing: forward and right (strafe), in cells. */
    walk(forward, right = 0) { const a = rc.player.angle, c = Math.cos(a), s = Math.sin(a); rc.move(c * forward - s * right, s * forward + c * right); },
    turn(da) { rc.player.angle += da; },
    /**
     * Player control from the kit's input(): stick up/down walks, left/right turns (or strafes with stick: "strafe"), keys
     * l/r strafe, captured mouse motion (kino.input.capturePointer(true) first) and touchLook drags turn. Walking diagonally
     * is no faster. o: { moveSpeed = 3 cells/s, turnSpeed = 2.5 rad/s, mouse = 0.003 rad per CSS px, stick = "turn" }.
     */
    control(inp, dtMs, o = NONE) {
      const moveSpeed = o.moveSpeed ?? 3, turnSpeed = o.turnSpeed ?? 2.5, mouse = o.mouse ?? 0.003, strafing = o.stick === "strafe";
      const j = inp.joystick(), dt = dtMs / 1000;
      const fwd = -j.dy, side = Math.max(-1, Math.min(1, (strafing ? j.dx : 0) + (inp.held("r") ? 1 : 0) - (inp.held("l") ? 1 : 0)));
      rc.player.angle += (strafing ? 0 : j.dx * turnSpeed * dt) + look * mouse + touchTurn;
      look = 0; touchTurn = 0;
      const m = Math.max(1, Math.hypot(fwd, side));
      if (fwd || side) rc.walk((fwd / m) * moveSpeed * dt, (side / m) * moveSpeed * dt);
    },
    /**
     * Drag-to-look for phones: a finger that lands on one half of the screen (`side`, default "right") and is not claimed
     * by a touch control turns the view by `sensitivity` rad per logical px of horizontal drag (applied in control()).
     * Create the kit's joystick (side "left") first. o: { pointers | input (made with pointers), side, sensitivity = 0.01,
     * viewW (number or function, the pointers' logical width; without it the whole screen looks) }. Returns
     * { active, dispose() }.
     */
    touchLook({ pointers, input, side = "right", sensitivity = 0.01, viewW } = {}) {
      const P = pointers || input?.pointers;
      if (!P) throw new Error("raycast: touchLook needs pointers (pass `pointers` or an `input` made with them)");
      const h = { active: false, id: null, lastX: 0 };
      const offs2 = [
        P.onDown((q) => {
          if (h.id !== null || q.claimed || q.type === "mouse") return;
          const w = typeof viewW === "function" ? viewW() : viewW;
          if (w && (side === "left" ? q.x >= w / 2 : q.x < w / 2)) return;
          h.id = q.id; h.lastX = q.x; h.active = true; q.claimed = true;
        }),
        P.onMove((q) => { if (q.id !== h.id) return; touchTurn = Math.max(-Math.PI, Math.min(Math.PI, touchTurn + (q.x - h.lastX) * sensitivity)); h.lastX = q.x; }),
        P.onUp((q) => { if (q.id === h.id) { h.id = null; h.active = false; } }),
      ];
      h.dispose = () => { for (const f of offs2) f(); const i = touchLooks.indexOf(h); if (i >= 0) touchLooks.splice(i, 1); };
      touchLooks.push(h);
      return h;
    },
    /** Animates doors (speed = full opens per second); a closing door waits while the player stands in it. */
    update(dtMs) {
      const p = rc.player, r = rc.radius;
      for (const d of doors) {
        if (d.amount === d.target) continue;
        const inside = p.x + r > d.x && p.x - r < d.x + 1 && p.y + r > d.y && p.y - r < d.y + 1;
        if (d.target < d.amount && inside) continue;
        const step = (d.speed * dtMs) / 1000;
        d.amount = d.target > d.amount ? Math.min(d.target, d.amount + step) : Math.max(d.target, d.amount - step);
      }
    },
    /** Internal resolution (the knob for slow devices); 320x200 by default. */
    resolution(w, h) {
      W = w; H = h;
      if (canvas) { canvas.width = w; canvas.height = h; octx = canvas.getContext("2d"); }
      image = octx?.createImageData?.(w, h) ?? (globalThis.ImageData ? new ImageData(w, h) : { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      buf = new Uint32Array(image.data.buffer);
      rc.zbuf = new Float32Array(w);
      rc.image = image;
    },
    /** Renders one frame into rc.image (an ImageData at the internal resolution) and returns it. */
    render() {
      const p = rc.player, k = Math.tan((rc.fov * DEG) / 2), focal = W / 2 / k, half = H / 2, zbuf = rc.zbuf;
      const dirX = Math.cos(p.angle), dirY = Math.sin(p.angle), plX = -dirY * k, plY = dirX * k;
      // floor and ceiling, one row (and its mirror) at a time
      for (let y = (H >> 1) + (H & 1); y < H; y++) { // an odd height's horizon row is filled below
        const rowDist = (0.5 * focal) / (y + 0.5 - half), f = light(rowDist), g = 256 - f, top = H - 1 - y;
        if (typeof floorC === "object" || typeof ceilC === "object") {
          const x0 = dirX - plX, y0 = dirY - plY, stepX = (rowDist * 2 * plX) / W, stepY = (rowDist * 2 * plY) / W;
          let fx = p.x + rowDist * x0 + stepX / 2, fy = p.y + rowDist * y0 + stepY / 2;
          for (let x = 0; x < W; x++, fx += stepX, fy += stepY) {
            const cx = fx - Math.floor(fx), cy = fy - Math.floor(fy);
            buf[y * W + x] = typeof floorC === "object" ? shade(floorC.px[((cy * floorC.h) | 0) * floorC.w + ((cx * floorC.w) | 0)], f, g) : shade(flatFloor, f, g);
            buf[top * W + x] = typeof ceilC === "object" ? shade(ceilC.px[((cy * ceilC.h) | 0) * ceilC.w + ((cx * ceilC.w) | 0)], f, g) : shade(flatCeil, f, g);
          }
        } else {
          buf.fill(shade(flatFloor, f, g), y * W, y * W + W);
          buf.fill(shade(flatCeil, f, g), top * W, top * W + W);
        }
      }
      if (H & 1 && H > 1) buf.copyWithin((H >> 1) * W, ((H >> 1) - 1) * W, (H >> 1) * W); // horizon row = the ceiling row above
      // walls
      for (let x = 0; x < W; x++) {
        const cam = (2 * (x + 0.5)) / W - 1;
        castRay(rc, p.x, p.y, dirX + plX * cam, dirY + plY * cam, hit);
        if (!hit.hit) { zbuf[x] = Infinity; continue; }
        const d = Math.max(hit.dist, EPS), lineH = focal / d;
        zbuf[x] = d;
        let f = light(d);
        if (hit.side === 1) f = (f * sideF) >> 8;
        const g = 256 - light(d), y0 = Math.max(0, Math.ceil(half - lineH / 2 - 0.5)), y1 = Math.min(H, Math.ceil(half + lineH / 2 - 0.5));
        const t = textures[hit.tex];
        if (!t) { const c = shade(FLAT, f, g); for (let y = y0; y < y1; y++) buf[y * W + x] = c; continue; }
        const tx = Math.min(t.w - 1, (hit.u * t.w) | 0), step = t.h / lineH;
        let ty = (y0 + 0.5 - (half - lineH / 2)) * step;
        for (let y = y0; y < y1; y++, ty += step) buf[y * W + x] = shade(t.px[Math.min(t.h - 1, ty | 0) * t.w + tx], f, g);
      }
      // sprites, far to near, clipped per column by the walls' depth
      vis.length = 0;
      for (const s of sprites) {
        if (s.hidden || !projectSprite(p, rc.fov, W, s.x, s.y, proj)) { s.depth = Infinity; continue; }
        s.depth = proj.depth; s.screenX = proj.screenX; vis.push(s);
      }
      vis.sort(byDepth);
      for (const s of vis) {
        const t = texOf(s);
        if (!t) continue;
        const sh = (focal / s.depth) * (s.scale ?? 1), sw = (sh * t.w) / t.h, bottom = half + focal / (2 * s.depth) - ((s.z ?? 0) * focal) / s.depth;
        const left = s.screenX - sw / 2, top = bottom - sh;
        const x0 = Math.max(0, Math.ceil(left - 0.5)), x1 = Math.min(W, Math.ceil(left + sw - 0.5));
        const y0 = Math.max(0, Math.ceil(top - 0.5)), y1 = Math.min(H, Math.ceil(bottom - 0.5));
        const f = light(s.depth), g = 256 - f;
        for (let x = x0; x < x1; x++) {
          if (s.depth >= zbuf[x]) continue;
          const tx = Math.min(t.w - 1, (((x + 0.5 - left) * t.w) / sw) | 0);
          for (let y = y0; y < y1; y++) {
            const c = t.px[Math.min(t.h - 1, (((y + 0.5 - top) * t.h) / sh) | 0) * t.w + tx];
            if (c >>> 24 >= 128) buf[y * W + x] = shade(c, f, g);
          }
        }
      }
      return image;
    },
    /** Renders and draws the frame scaled crisp at (x, y, w, h) in the ctx's units (default: the internal size). */
    draw(ctx, x = 0, y = 0, w = W, h = H) {
      if (!canvas) { canvas = (o.makeCanvas || defaultCanvas)(W, H); rc.resolution(W, H); }
      rc.render();
      octx.putImageData(image, 0, 0);
      const smooth = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(canvas, x, y, w, h);
      ctx.imageSmoothingEnabled = smooth;
    },
    /**
     * The first thing straight along `angle`: { dist, x, y, mapX, mapY, door, sprite, wall } (wall: a wall or door was hit).
     * Sprites take part only when they have a `radius` (enemies, targets). o: { from = player, maxDist, filter(sprite) }.
     */
    hitScan(angle, { from = rc.player, maxDist = Infinity, filter } = {}) {
      const dx = Math.cos(angle), dy = Math.sin(angle), h = castRay(rc, from.x, from.y, dx, dy, {}, maxDist);
      let best = h.hit ? h.dist : maxDist, sprite = null;
      for (const s of sprites) {
        if (!(s.radius > 0) || s.hidden || s === from || (filter && !filter(s))) continue;
        const rx = s.x - from.x, ry = s.y - from.y, along = rx * dx + ry * dy, perp2 = rx * rx + ry * ry - along * along, r2 = s.radius * s.radius;
        if (along <= 0 || perp2 > r2) continue;
        const t = along - Math.sqrt(r2 - perp2);
        if (t < best) { best = t; sprite = s; }
      }
      return { dist: best, x: from.x + dx * best, y: from.y + dy * best, mapX: sprite ? -1 : h.mapX, mapY: sprite ? -1 : h.mapY, door: sprite ? null : h.door, sprite, wall: !sprite && h.hit };
    },
    /** True when no wall or closed door part stands between points a and b (sprites never block sight). */
    lineOfSight(a, b) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
      return d < EPS || !castRay(rc, a.x, a.y, dx / d, dy / d, hit, d).hit;
    },
    /** A top-down map at (x, y), `cell` px per cell. colors: { wall, door, sprite, player, empty }. */
    minimap(ctx, x, y, cell = 4, { wall = "#888", door = "#c84", sprite = "#e44", player = "#ff0", empty = null } = {}) {
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const i = r * cols + c, d = doorCells[i];
        const col = cells[i] ? wall : d ? (d.amount < 1 ? door : empty) : empty;
        if (col) { ctx.fillStyle = col; ctx.fillRect(x + c * cell, y + r * cell, cell, cell); }
      }
      ctx.fillStyle = sprite;
      for (const s of sprites) if (!s.hidden) ctx.fillRect(x + s.x * cell - 1, y + s.y * cell - 1, 2, 2);
      const p = rc.player, px = x + p.x * cell, py = y + p.y * cell;
      ctx.fillStyle = player; ctx.fillRect(px - 1.5, py - 1.5, 3, 3);
      ctx.strokeStyle = player; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + Math.cos(p.angle) * cell * 1.5, py + Math.sin(p.angle) * cell * 1.5); ctx.stroke();
    },
    /** Stops listening to mouse look, pause and every touchLook. */
    destroy() { for (const f of offs) if (typeof f === "function") f(); while (touchLooks.length) touchLooks[0].dispose(); },
  };
  rc.resolution(o.width ?? 320, o.height ?? 200);
  return rc;
}
