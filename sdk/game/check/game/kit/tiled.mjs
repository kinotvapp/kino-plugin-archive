// Tiled map import for Kino canvas games (MIT, no dependencies): .tmj/.json maps with .tsj/embedded tilesets become
// world() layers, tiles() colliders (solid / oneWay / slope from tile or layer properties), per-tile collision shapes,
// entities for objects, image layers, parallax, opacity, animated tiles and flipped tiles. Orthogonal maps only.
import { box, circle, tiles, world as makeWorld } from "./world.mjs";

const FLIP_H = 0x80000000, FLIP_V = 0x40000000, FLIP_D = 0x20000000, ID_MASK = 0x0fffffff; // 0x10000000 (hex rotation) is dropped

const dirname = (u) => u.slice(0, u.lastIndexOf("/") + 1);
function resolve(base, rel) {
  if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(rel)) return rel;
  const out = [];
  for (const p of (dirname(base) + rel).split("/")) { if (p === "..") out.pop(); else if (p !== ".") out.push(p); }
  return out.join("/");
}
// Tiled 1.x lists properties as [{name,type,value}]; very old maps use a plain object.
// Colour properties (#AARRGGBB or #RRGGBB) become CSS rgba(); file properties resolve against `base`.
const color = (v) => { const h = String(v).replace("#", ""); if (!/^[0-9a-f]{6}$|^[0-9a-f]{8}$/i.test(h)) return v; const o = h.length === 8 ? 2 : 0, n = (i) => parseInt(h.substr(o + i, 2), 16); return `rgba(${n(0)},${n(2)},${n(4)},${o ? +(parseInt(h.substr(0, 2), 16) / 255).toFixed(3) : 1})`; };
const props = (p, base) => Array.isArray(p) ? Object.fromEntries(p.map((x) => [x.name, x.type === "color" && x.value ? color(x.value) : x.type === "file" && x.value && base ? resolve(base, x.value) : x.value])) : (p || {});
const bool = (v) => v === true || v === "true";

const defaultJson = async (u) => (await fetch(u)).json();
const defaultImage = (u) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("tiled: cannot load image " + u)); i.src = u; });
async function defaultInflate(bytes, compression) {
  if (compression !== "zlib" && compression !== "gzip") throw new Error("tiled: unsupported compression '" + compression + "' (use none, zlib or gzip)");
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(compression === "zlib" ? "deflate" : "gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function decode(data, encoding, compression, inflate, n) {
  if (Array.isArray(data)) return Uint32Array.from(data);
  if (encoding !== "base64") throw new Error("tiled: unsupported tile data encoding");
  const bin = atob(data);
  let bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (compression) bytes = await inflate(bytes, compression);
  const out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = (bytes[i * 4] | (bytes[i * 4 + 1] << 8) | (bytes[i * 4 + 2] << 16) | (bytes[i * 4 + 3] << 24)) >>> 0;
  return out;
}

// Bounding box of a Tiled collision/object shape relative to its origin. Polygons, polylines and rotation become
// axis-aligned bounding boxes (colliders are boxes and circles only).
function shapeBox(o) {
  const pts = o.polygon || o.polyline;
  if (!pts) return { x: o.x || 0, y: o.y || 0, w: o.width || 0, h: o.height || 0 };
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), x0 = Math.min(...xs), y0 = Math.min(...ys);
  return { x: (o.x || 0) + x0, y: (o.y || 0) + y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
}
// Apply tile flips to a box inside a size x size tile.
function flipBox(b, fh, fv, fd, tw, th) {
  let { x, y, w, h } = b;
  if (fd) [x, y, w, h] = [y, x, h, w];
  if (fh) x = tw - x - w;
  if (fv) y = th - y - h;
  return { x, y, w, h };
}

// Options: loadJson(url) -> object, loadImage(url) -> image, world (created when absent), rigid (a rigid.mjs world: each solid
// tile collider is added with rigid.fromTiles; slope and one-way tiles stay arcade-only), arcade physics needs nothing extra
// (colliders live in `world`). parallaxy is ignored (world layers have one parallax factor: parallaxx wins). Draw with
// `map.draw(ctx, cam)` so tile layers cull to the screen (plain world.draw works but draws every tile).
// onObject(type, obj) -> entity | undefined (or a { type: fn } map),
// inflate(bytes, 'zlib'|'gzip') -> bytes (default DecompressionStream), order (first world layer order, default 0),
// group / collidesWith (collision groups of the map colliders; layer properties `group` / `collidesWith` "a,b" override).
export async function loadTiled(url, { loadJson = defaultJson, loadImage = defaultImage, world, rigid, onObject, inflate = defaultInflate, order = 0, group = "solid", collidesWith = ["player", "enemy"] } = {}) {
  const getJson = async (u) => {
    if (/\.(tmx|tsx)([?#]|$)/i.test(u)) throw new Error("tiled: TMX/TSX (XML) is not supported; export the map as JSON (.tmj/.tsj)");
    const j = await loadJson(u);
    if (typeof j === "string") throw new Error("tiled: expected JSON but got text (XML .tmx/.tsx maps are not supported; export as .tmj/.tsj)");
    return j;
  };
  const map = await getJson(url);
  if ((map.orientation || "orthogonal") !== "orthogonal") throw new Error("tiled: unsupported orientation '" + map.orientation + "' (only orthogonal)");
  const tw = map.tilewidth, th = map.tileheight;
  if (tw !== th) console.warn("tiled: non-square tiles; colliders use the tile width as cell size and will be misaligned vertically");
  const mapProps = props(map.properties, url);
  const bodies = [];

  // Tilesets (external ones are loaded and merged with their firstgid).
  const tilesets = [];
  for (const raw of map.tilesets) {
    const base = raw.source ? resolve(url, raw.source) : url;
    const ts = raw.source ? { ...(await getJson(base)), firstgid: raw.firstgid } : raw;
    if (ts.tiles && !Array.isArray(ts.tiles)) throw new Error("tiled: old tileset format (tiles as an object); re-save the tileset with Tiled 1.2 or newer");
    const t = { firstgid: ts.firstgid, name: ts.name, tw: ts.tilewidth, th: ts.tileheight, columns: ts.columns || 0, margin: ts.margin || 0, spacing: ts.spacing || 0, count: ts.tilecount || 0, img: null, imgs: new Map(), tiles: new Map(), anim: new Map() };
    if (ts.image) t.img = await loadImage(resolve(base, ts.image));
    for (const tile of ts.tiles || []) {
      const info = { props: props(tile.properties, base), shapes: (tile.objectgroup?.objects || []).filter((o) => !o.point).map((o) => ({ ...shapeBox(o), circle: o.ellipse && o.width === o.height })) };
      t.tiles.set(tile.id, info);
      if (tile.image) t.imgs.set(tile.id, await loadImage(resolve(base, tile.image)));
      if (tile.animation?.length) t.anim.set(tile.id, { frames: tile.animation, t: 0, f: 0 });
    }
    if (!t.count && t.columns && ts.imageheight) t.count = t.columns * Math.floor(ts.imageheight / ts.tileheight);
    tilesets.push(t);
  }
  tilesets.sort((a, b) => a.firstgid - b.firstgid);
  const tsOf = (id) => { for (let i = tilesets.length - 1; i >= 0; i--) if (id >= tilesets[i].firstgid) return tilesets[i]; return null; };
  const maxTW = Math.max(tw, ...tilesets.map((t) => t.tw)), maxTH = Math.max(th, ...tilesets.map((t) => t.th));
  const anims = tilesets.flatMap((t) => [...t.anim.values()]);

  const w = world ?? makeWorld({});
  const layers = [], objects = [];
  let nextOrder = order;
  const used = new Set();
  const unique = (n) => { let u = n, i = 2; while (used.has(u)) u = n + "#" + i++; used.add(u); return u; };
  const view = { x: 0, y: 0, w: Infinity, h: Infinity };

  // Draw one tile (id = local id after animation) at x,y of the layer space.
  const drawTile = (ctx, ts, local, flags, x, y) => {
    const img = ts.imgs.size ? ts.imgs.get(local) : ts.img;
    if (!img) return;
    let sx = 0, sy = 0, sw = ts.tw, sh = ts.th;
    if (ts.imgs.size) { sw = img.width; sh = img.height; } else { sx = ts.margin + (local % ts.columns) * (ts.tw + ts.spacing); sy = ts.margin + Math.floor(local / ts.columns) * (ts.th + ts.spacing); }
    if (!flags) { ctx.drawImage(img, sx, sy, sw, sh, x, y, sw, sh); return; }
    ctx.save();
    ctx.translate(x, y);
    let a = 1, b = 0, c = 0, d = 1, e = 0, f = 0;
    if (flags & FLIP_D) { a = 0; b = 1; c = 1; d = 0; }
    if (flags & FLIP_H) { a = -a; c = -c; e = sw; }
    if (flags & FLIP_V) { b = -b; d = -d; f = sh; }
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    ctx.restore();
  };

  const collide = (L) => { const p = props(L.properties); return { group: p.group || group, collidesWith: p.collidesWith ? String(p.collidesWith).split(",").map((s) => s.trim()) : collidesWith }; };
  const addLayer = (name, patch) => w.addLayer({ name, order: nextOrder++, ...patch }); // returns the stored layer (author-declared settings win)

  async function addTileLayer(L, name, st) {
    let cols = L.width, rows = L.height, col0 = 0, row0 = 0, data;
    if (L.chunks) { // infinite map: fold the chunks into one grid
      const x0 = Math.min(...L.chunks.map((c) => c.x)), y0 = Math.min(...L.chunks.map((c) => c.y));
      cols = Math.max(...L.chunks.map((c) => c.x + c.width)) - x0; rows = Math.max(...L.chunks.map((c) => c.y + c.height)) - y0; col0 = x0; row0 = y0;
      data = new Uint32Array(cols * rows);
      for (const c of L.chunks) {
        const d = await decode(c.data, L.encoding, L.compression, inflate, c.width * c.height);
        for (let j = 0; j < c.height; j++) for (let i = 0; i < c.width; i++) data[(c.y - y0 + j) * cols + (c.x - x0 + i)] = d[j * c.width + i];
      }
    } else data = await decode(L.data, L.encoding, L.compression, inflate, cols * rows);
    const lp = props(L.properties, url), ox = st.ox + col0 * tw, oy = st.oy + row0 * th;
    const layer = { name, type: "tilelayer", visible: st.visible, opacity: st.opacity, parallax: st.px, offsetx: st.ox, offsety: st.oy, properties: lp, data, cols, rows, col0, row0 };
    layers.push(layer);
    const wl = addLayer(name, { alpha: st.opacity, visible: st.visible, parallax: st.px });
    const sprite = { draw(ctx, x, y) {
      const px = view.x * wl.parallax, py = view.y * wl.parallax;
      const c0 = Math.max(0, Math.floor((px - x) / tw - (maxTW - tw) / tw)), c1 = Math.min(cols - 1, Math.ceil((px + view.w - x) / tw) - 1);
      const r0 = Math.max(0, Math.floor((py - y) / th)), r1 = Math.min(rows - 1, Math.ceil((py + view.h - y + (maxTH - th)) / th) - 1);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const raw = data[r * cols + c];
        if (!raw) continue;
        const ts = tsOf(raw & ID_MASK);
        if (!ts) continue;
        let local = (raw & ID_MASK) - ts.firstgid;
        const an = ts.anim.get(local);
        if (an) local = an.frames[an.f].tileid;
        drawTile(ctx, ts, local, raw & (FLIP_H | FLIP_V | FLIP_D), x + c * tw, y + (r + 1) * th - ts.th);
      }
    } };
    w.add({ x: ox, y: oy, layer: name, z: 0, sprite });

    // Colliders: one tiles() for solid/slope cells, one for one-way cells, plus box entities for per-tile shapes.
    const lSolid = bool(lp.solid), lOne = bool(lp.oneWay), g = collide(L);
    const kind = new Uint8Array(cols * rows), slopes = new Map(); // 1 solid, 2 one-way
    let any = false;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const raw = data[r * cols + c];
      if (!raw) continue;
      const ts = tsOf(raw & ID_MASK);
      if (!ts) continue;
      const local = (raw & ID_MASK) - ts.firstgid, info = ts.tiles.get(local), tp = info?.props || {};
      const fh = !!(raw & FLIP_H), fv = !!(raw & FLIP_V), fd = !!(raw & FLIP_D);
      if ((tp.slope === "/" || tp.slope === "\\") && (fv || fd)) throw new Error("tiled: slope tiles cannot be flipped vertically or diagonally (only horizontally)");
      const sl = tp.slope === "/" || tp.slope === "\\" ? (fh ? (tp.slope === "/" ? "\\" : "/") : tp.slope) : null;
      if (sl) { slopes.set(r * cols + c, sl); any = true; continue; }
      const one = tp.oneWay !== undefined ? bool(tp.oneWay) : lOne;
      if (info?.shapes.length && tp.solid !== false) {
        for (const s of info.shapes) {
          const b = flipBox(s, fh, fv, fd, ts.tw, ts.th);
          w.add({ x: ox + c * tw, y: oy + r * th, w: b.w, h: b.h, collider: s.circle ? circle({ r: b.w / 2, offX: b.x + b.w / 2, offY: b.y + b.h / 2 }) : box({ w: b.w, h: b.h, offX: b.x, offY: b.y }), solid: true, ...(one ? { oneWay: "up" } : {}), ...g });
        }
      } else if (one) { kind[r * cols + c] = 2; any = true; }
      else if (tp.solid !== undefined ? bool(tp.solid) : lSolid) { kind[r * cols + c] = 1; any = true; }
    }
    if (any) {
      const mk = (want, extra) => {
        const solid = (c, r) => c >= 0 && r >= 0 && c < cols && r < rows && kind[r * cols + c] === want;
        // shortcut: tiles() has one square cell size, so non-square maps use the tile width, split the size if you need both
        return w.add({ x: ox, y: oy, collider: tiles({ cols, rows, size: tw, solid, ...(want === 1 ? { slope: (c, r) => slopes.get(r * cols + c) ?? null } : {}) }), solid: true, ...extra, ...g });
      };
      const main = mk(1, {});
      if (rigid && kind.includes(1)) bodies.push(rigid.fromTiles(main.collider, { x: ox, y: oy }));
      if (kind.includes(2)) mk(2, { oneWay: "up" });
    }
    return layer;
  }

  async function addImageLayer(L, name, st) {
    const img = L.image ? await loadImage(resolve(url, L.image)) : null;
    layers.push({ name, type: "imagelayer", visible: st.visible, opacity: st.opacity, parallax: st.px, offsetx: st.ox, offsety: st.oy, properties: props(L.properties, url), image: img });
    addLayer(name, { alpha: st.opacity, visible: st.visible, parallax: st.px });
    if (img) w.add({ x: st.ox, y: st.oy, layer: name, z: 0, sprite: { draw: (ctx, x, y) => ctx.drawImage(img, x, y) } });
  }

  function addObjectLayer(L, name, st) {
    const layer = { name, type: "objectgroup", visible: st.visible, opacity: st.opacity, parallax: st.px, offsetx: st.ox, offsety: st.oy, properties: props(L.properties, url), objects: [] };
    layers.push(layer);
    addLayer(name, { alpha: st.opacity, visible: st.visible, parallax: st.px });
    const g = collide(L);
    for (const o of L.objects || []) {
      const raw = o.gid || 0, gid = raw & ID_MASK, ts = gid ? tsOf(gid) : null, h = o.height || 0;
      const obj = { id: o.id, name: o.name || "", type: o.type || o.class || "", x: st.ox + o.x, y: st.oy + o.y - (gid ? h : 0), w: o.width || 0, h, rotation: o.rotation || 0,
        ellipse: !!o.ellipse, point: !!o.point, polygon: o.polygon, polyline: o.polyline, gid, flags: raw & (FLIP_H | FLIP_V | FLIP_D), visible: o.visible !== false, properties: props(o.properties, url), layer: name, entity: null };
      layer.objects.push(obj); objects.push(obj);
      const factory = typeof onObject === "function" ? onObject : (onObject && Object.hasOwn(onObject, obj.type) ? onObject[obj.type] : undefined);
      let e = factory ? factory(obj.type, obj) : undefined;
      if (!e && ts && obj.visible) { // decoration: a tile object draws its tile, scaled to w/h and rotated around its bottom-left corner
        const local = gid - ts.firstgid, self = obj, plain = !obj.rotation && (!obj.w || obj.w === ts.tw) && (!obj.h || obj.h === ts.th);
        e = { x: obj.x, y: obj.y, w: obj.w, h: obj.h, z: 0, sprite: { draw: (ctx, x, y) => {
          const an = ts.anim.get(local), id = an ? an.frames[an.f].tileid : local;
          if (plain) return drawTile(ctx, ts, id, self.flags, x, y + self.h - ts.th);
          ctx.save();
          ctx.translate(x, y + self.h);
          if (self.rotation) ctx.rotate(self.rotation * Math.PI / 180);
          ctx.scale((self.w || ts.tw) / ts.tw, (self.h || ts.th) / ts.th);
          drawTile(ctx, ts, id, self.flags, 0, -ts.th);
          ctx.restore();
        } } };
      } else if (!e && !ts && bool(obj.properties.solid) && !obj.point) {
        const b = shapeBox({ x: 0, y: 0, width: obj.w, height: obj.h, polygon: obj.polygon, polyline: obj.polyline });
        e = { x: obj.x, y: obj.y, w: b.w, h: b.h, collider: box({ w: b.w, h: b.h, offX: b.x, offY: b.y }), solid: true, ...g };
      }
      if (e) { e.layer ??= name; obj.entity = w.add(e); }
    }
  }

  async function walk(list, st, prefix) {
    for (const L of list) {
      const s = { visible: st.visible && L.visible !== false, opacity: st.opacity * (L.opacity ?? 1), px: st.px * (L.parallaxx ?? 1), py: st.py * (L.parallaxy ?? 1), ox: st.ox + (L.offsetx || 0), oy: st.oy + (L.offsety || 0) };
      const name = unique(prefix + L.name);
      if (L.type === "group") await walk(L.layers || [], s, name + "/");
      else if (L.type === "tilelayer") await addTileLayer(L, name, s);
      else if (L.type === "imagelayer") await addImageLayer(L, name, s);
      else if (L.type === "objectgroup") addObjectLayer(L, name, s);
    }
  }
  await walk(map.layers, { visible: true, opacity: 1, px: 1, py: 1, ox: 0, oy: 0 }, "");

  const find = (l) => typeof l === "number" ? layers[l] : layers.find((x) => x.name === l);
  const first = layers.find((l) => l.type === "tilelayer");
  return {
    layers, tilesets, objects, bodies, world: w, properties: mapProps, view,
    cols: first?.cols ?? map.width, rows: first?.rows ?? map.height, tileWidth: tw, tileHeight: th,
    width: (first?.cols ?? map.width) * tw, height: (first?.rows ?? map.height) * th,
    tileAt(layer, col, row) {
      const L = find(layer);
      if (!L?.data) return null;
      const c = col - L.col0, r = row - L.row0;
      if (c < 0 || r < 0 || c >= L.cols || r >= L.rows) return null;
      const raw = L.data[r * L.cols + c];
      if (!raw) return null;
      const ts = tsOf(raw & ID_MASK), id = (raw & ID_MASK) - ts.firstgid, an = ts.anim.get(id);
      return { gid: raw & ID_MASK, id, frame: an ? an.frames[an.f].tileid : id, flipH: !!(raw & FLIP_H), flipV: !!(raw & FLIP_V), flipD: !!(raw & FLIP_D), tileset: ts, properties: ts.tiles.get(id)?.props || {} };
    },
    // Advances animated tiles; call once per frame with the frame time in ms.
    update(dtMs) {
      for (let i = 0; i < anims.length; i++) {
        const a = anims[i];
        a.t += dtMs;
        for (let guard = 0; guard < 1000; guard++) { const d = a.frames[a.f].duration || 1; if (a.t < d) break; a.t -= d; a.f = (a.f + 1) % a.frames.length; }
      }
    },
    // cam = { x, y, w, h }: draws every layer through world.draw (w/h let tile layers cull to the screen).
    draw(ctx, cam) {
      view.x = cam?.x ?? 0; view.y = cam?.y ?? 0; view.w = cam?.w ?? Infinity; view.h = cam?.h ?? Infinity;
      w.draw(ctx, cam);
    },
  };
}
