// Text for Kino canvas games (MIT, no dependencies): bitmap fonts from the author's own art (AngelCode BMFont as
// text, XML or the JSON that common tools export), word-wrapped drawing with kerning for bitmap or CSS fonts, the
// `t({ es, en })` localisation helper and the `kinoTheme()` style preset.

const K = (k) => k || globalThis.kino;
const ATTR = /(\w+)=("[^"]*"|\S+)/g;
const attrs = (s) => { const o = {}; for (const [, k, v] of s.matchAll(ATTR)) o[k] = v.replace(/^"|"$/g, ""); return o; };
const num = (v, d = 0) => (v === undefined || v === "" || Number.isNaN(Number(v)) ? d : Number(v));

// Both text lines (`char id=…`) and XML tags (`<char id="…"/>`) reduce to (tag, attributes) records.
function records(src) {
  if (/^\s*</.test(src)) return [...src.matchAll(/<(\w+)([^>]*)>/g)].map((m) => [m[1], attrs(m[2])]);
  return src.split(/\r?\n/).map((l) => l.trim().match(/^(\w+)\s*(.*)$/)).filter(Boolean).map((m) => [m[1], attrs(m[2])]);
}

function fromJson(j) {
  return {
    lineHeight: num(j.common?.lineHeight), base: num(j.common?.base),
    chars: (j.chars || []).map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.width, h: c.height, xo: c.xoffset, yo: c.yoffset, xa: c.xadvance })),
    kernings: (j.kernings || []).map((k) => [k.first, k.second, k.amount]),
  };
}

function fromRecords(recs) {
  const out = { lineHeight: 0, base: 0, chars: [], kernings: [] };
  for (const [tag, a] of recs) {
    if (tag === "common") { out.lineHeight = num(a.lineHeight); out.base = num(a.base); }
    else if (tag === "char") out.chars.push({ id: num(a.id), x: num(a.x), y: num(a.y), w: num(a.width), h: num(a.height), xo: num(a.xoffset), yo: num(a.yoffset), xa: num(a.xadvance) });
    else if (tag === "kerning") out.kernings.push([num(a.first), num(a.second), num(a.amount)]);
  }
  return out;
}

/** Bitmap font from BMFont data (text, XML, JSON string or parsed JSON) and its page image (first page only). */
export function bitmapFont(src, image) {
  const p = typeof src === "string" ? (/^\s*\{/.test(src) ? fromJson(JSON.parse(src)) : fromRecords(records(src))) : fromJson(src);
  const glyphs = {}, kerning = {};
  for (const { id, ...g } of p.chars) glyphs[id] = g;
  for (const [a, b, amt] of p.kernings) kerning[a + "," + b] = amt;
  return { image, lineHeight: p.lineHeight, base: p.base, glyphs, kerning };
}

const isBitmap = (f) => typeof f === "object" && f !== null && !!f.glyphs;
const cssSize = (f) => Number(/(\d+(?:\.\d+)?)px/.exec(f)?.[1] || 16);

// shortcut: without a ctx, CSS text width is estimated at 0.55 em per char; pass `ctx` for exact metrics.
function widthFn(font, ctx) {
  if (isBitmap(font)) {
    return (s) => {
      let w = 0, prev = null;
      for (const ch of s) {
        const id = ch.codePointAt(0), g = font.glyphs[id];
        if (!g) continue;
        w += g.xa + (prev === null ? 0 : font.kerning[prev + "," + id] || 0);
        prev = id;
      }
      return w;
    };
  }
  if (ctx?.measureText) return (s) => { ctx.font = font; return ctx.measureText(s).width; };
  return (s) => s.length * cssSize(font) * 0.55;
}

const lineHeightOf = (font, o) => o.lineHeight ?? (isBitmap(font) ? font.lineHeight : cssSize(font) * 1.25);

function wrap(w, text, maxWidth) {
  const lines = [];
  for (const para of String(text).split("\n")) {
    if (!(maxWidth > 0)) { lines.push(para); continue; }
    let cur = "";
    for (const word of para.split(" ")) {
      const next = cur ? cur + " " + word : word;
      if (cur && w(next) > maxWidth) { lines.push(cur); cur = word; } else cur = next;
    }
    lines.push(cur);
  }
  return lines;
}

/** Size of wrapped text: { width, height, lines }. o: { maxWidth, lineHeight, ctx } (ctx = exact CSS metrics). */
export function measure(font, text, o = {}) {
  const w = widthFn(font, o.ctx), lines = wrap(w, text, o.maxWidth);
  return { width: Math.max(0, ...lines.map(w)), height: lines.length * lineHeightOf(font, o), lines };
}

/** Draws text with its top-left at (x, y) (align moves the anchor). `font` is a bitmapFont() or a CSS font string.
 *  o: { maxWidth, align: 'left'|'center'|'right', lineHeight, color } — `color` applies to CSS fonts only
 *  (a bitmap font keeps the colours of its own art). Returns the measured block. */
export function drawText(ctx, font, text, x, y, o = {}) {
  const m = measure(font, text, { ...o, ctx }), w = widthFn(font, ctx), lh = lineHeightOf(font, o);
  const css = !isBitmap(font);
  if (css) { ctx.font = font; if (o.color) ctx.fillStyle = o.color; ctx.textBaseline = "top"; ctx.textAlign = "left"; }
  m.lines.forEach((line, i) => {
    const lw = w(line), lx = x - (o.align === "center" ? lw / 2 : o.align === "right" ? lw : 0), ly = y + i * lh;
    if (css) { ctx.fillText(line, lx, ly); return; }
    let cx = lx, prev = null;
    for (const ch of line) {
      const id = ch.codePointAt(0), g = font.glyphs[id];
      if (!g) continue;
      if (prev !== null) cx += font.kerning[prev + "," + id] || 0;
      if (g.w > 0 && g.h > 0) ctx.drawImage(font.image, g.x, g.y, g.w, g.h, cx + g.xo, ly + g.yo, g.w, g.h);
      cx += g.xa; prev = id;
    }
  });
  return m;
}

/** `{ es, en }` → the string for `lang` (default kino.device.lang), else en, else the first value. */
export function t(table, lang, kino) {
  lang = lang ?? K(kino)?.device?.lang;
  const primary = String(lang || "").toLowerCase().split(/[-_]/)[0]; // es-419 -> es
  return table[lang] ?? table[primary] ?? table.en ?? Object.values(table)[0];
}

const rgba = (c) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  if (!m) return c; // already CSS
  const [a, r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return `rgba(${r},${g},${b},${Number((a / 255).toFixed(3))})`;
};

/** Style object for menu()/widgets from Kino's theme tokens ('#AARRGGBB' → rgba()); a game may use it to look like the app. */
export function kinoTheme(theme) {
  theme = theme || globalThis.kino?.device?.theme || {};
  const map = { accent: "accent", onAccent: "onAccent", background: "surface", color: "textPrimary", outline: "outline", focusColor: "focus", onFocus: "onFocus" };
  const out = {};
  for (const [k, token] of Object.entries(map)) if (theme[token]) out[k] = rgba(theme[token]);
  return out;
}
