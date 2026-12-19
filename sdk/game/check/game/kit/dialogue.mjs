// Speech boxes for Kino canvas games (MIT, no dependencies): a typewriter reveal with a per-character sound hook, word wrap
// and pages, the speaker's name, a blinking "more" mark, choices inside the box (the ui.mjs menu, so the same styles, skins,
// cursor sprite and sounds), and ask() to show a thinking state while a door call (kino.plugins.call) is pending.
// The text is the game's own: nothing here is in Spanish or English.
import { drawText, measure } from "./text.mjs";
import { boxFill, button, menu } from "./ui.mjs";
import { skin as makeSkin } from "./skin.mjs";

const K = (o) => (o && o.kino) || globalThis.kino;
const DEFAULTS = { font: "28px sans-serif", color: "#ffffff", background: "rgba(32,34,44,0.92)", accent: "#4da3ff", padding: 12 };
const MAX_CHOICES = 6;
const BLINK_MS = 400;
const DOTS_MS = 300;

/**
 * dialogue(o) -> a speech box. o: { speed (characters/s, 40), lines (per page, 3), x, y, w, h (the box; default the bottom
 * of the view), margin (24), style ({ font, color, background, accent, nameFont, nameColor, moreColor, padding, radius,
 * border..., skin } as ui.mjs), choiceStyle (the choices' menu style, default style), onChar(ch, i) (at most once per update, the
 * newest character; never with reduced motion), onPage(i), reducedMotion,
 * and for the choices what menu() takes: sounds, audio, cursor, toLogical, fit, kino }.
 * Feed it input with handle(e), update(dtMs) and draw(ctx, viewW, viewH). While open the box is modal: handle() takes every
 * event (true), and also the release of a key whose press it took, even once that press closed it.
 */
export function dialogue(o = {}) {
  const S = { ...DEFAULTS, ...o.style };
  if (S.skin && !S.skin.pick) S.skin = makeSkin({ normal: S.skin });
  const speed = o.speed ?? 40, perPage = Math.max(1, o.lines ?? 3), margin = o.margin ?? 24;
  const reduced = () => o.reducedMotion ?? !!K(o)?.device?.reducedMotion;
  let vw = 0, ctxNow = null, t = 0, token = 0, settle = null, replaced, doneValue, choices = null, options = null, cancel = false;
  let source = null, pagedW = 0, pagedExact = false;
  const held = new Set(); // keys whose press the box took: their release is the box's too

  const d = {
    state: "idle", // idle | thinking | typing | waiting | choosing
    speaker: "", pages: [], page: 0, chars: 0,
    get open() { return d.state !== "idle"; },
    get shown() { return (d.pages[d.page]?.text ?? "").slice(0, Math.floor(d.chars)); },
    /** The choices' menu while they show (ui.mjs menu), else null. */
    get choices() { return choices; },
    say(speaker, text) { return new Promise((resolve) => { begin(speaker, undefined, resolve); show(text, undefined); }); },
    /** Resolves with the chosen index; -1 when replaced, or on Back (`b`) with { cancel: true }. 1..6 options. */
    choose(speaker, text, list, opts = {}) {
      if (!Array.isArray(list) || list.length < 1 || list.length > MAX_CHOICES) throw new RangeError(`choose takes 1..${MAX_CHOICES} options`);
      return new Promise((resolve) => { begin(speaker, -1, resolve); options = list.map(String); cancel = !!opts.cancel; show(text, undefined); });
    },
    /** ask(speaker, fn) or ask(fn): thinking until fn()'s promise settles, then its text (a string, or { text }) types out.
     *  Resolves with the text once dismissed, null when replaced; a failed fn() closes the box and rejects with its error. */
    ask(speaker, fn) {
      if (typeof speaker === "function") { fn = speaker; speaker = ""; }
      return new Promise((resolve, reject) => {
        const my = begin(speaker, null, resolve);
        d.state = "thinking";
        // fn runs now, inside the person's activation window (a door call right after their press counts as theirs).
        new Promise((r) => r(fn())).then((r) => {
          if (my !== token) return;
          const text = typeof r === "string" ? r : String(r?.text ?? "");
          show(text, text);
        }, (e) => {
          if (my !== token) return;
          settle = null; close(); reject(e);
        });
      });
    },
    close() { finish(replaced); },
    handle, update, draw,
  };

  const close = () => { d.state = "idle"; d.pages = []; d.page = 0; d.chars = 0; choices = null; options = null; source = null; };
  // A new line replaces whatever is showing: the old promise settles with its "replaced" value.
  function begin(speaker, onReplace, resolve) {
    const old = settle, oldValue = replaced;
    settle = resolve; replaced = onReplace; choices = null; options = null;
    old?.(oldValue);
    d.speaker = speaker ? String(speaker) : "";
    return ++token;
  }
  function finish(value) {
    const s = settle;
    settle = null; token++; close();
    s?.(value);
  }
  const boxW = () => o.w ?? Math.max(1, (vw || 960) - 2 * margin); // shortcut: before the first draw the view is taken as 960 wide
  // shortcut: before the first draw, wrapping uses the font's approximate widths (exact ones once a context was seen)
  function paginate(text) {
    const pages = [];
    for (const part of Array.isArray(text) ? text : [text]) {
      const lines = measure(S.font, String(part), { maxWidth: boxW() - 2 * S.padding, ctx: ctxNow || undefined }).lines;
      for (let i = 0; i < lines.length; i += perPage) { const l = lines.slice(i, i + perPage); pages.push({ lines: l, text: l.join("\n") }); }
    }
    return pages.length ? pages : [{ lines: [""], text: "" }];
  }
  function show(text, value) {
    doneValue = value; source = text; d.pages = paginate(text); pagedW = boxW(); pagedExact = !!ctxNow; turn(0);
  }
  // The box's width changed (rotation, resize) or exact metrics arrived: the same text flows again, keeping the place.
  function reflow() {
    const full = d.chars >= len(), wasLast = last();
    d.pages = paginate(source); pagedW = boxW(); pagedExact = !!ctxNow;
    d.page = wasLast ? d.pages.length - 1 : Math.min(d.page, d.pages.length - 1);
    d.chars = full ? len() : Math.min(d.chars, len());
  }
  function turn(i) { d.page = i; d.chars = 0; d.state = "typing"; o.onPage?.(i); }
  const len = () => d.pages[d.page].text.length;
  const last = () => d.page === d.pages.length - 1;
  function complete() {
    d.chars = len();
    if (!(last() && options)) { d.state = "waiting"; return; }
    d.state = "choosing";
    choices = menu({
      layout: "column", anchor: "bottomright", padding: margin, style: o.choiceStyle || o.style || {}, sounds: o.sounds, audio: o.audio,
      cursor: o.cursor, toLogical: o.toLogical, fit: o.fit, kino: o.kino, reducedMotion: o.reducedMotion,
      onBack: cancel ? () => finish(-1) : undefined,
    });
    options.forEach((label, i) => choices.add(button(label, () => finish(i))));
  }

  const advances = (e) => (e.type === "down" && (e.key === "ok" || e.key === "a")) || e.type === "tap";
  function handle(e) {
    if (e.type === "up" && held.delete(e.key)) return true;
    // A release whose press the game saw stays the game's (else its key would stick); everything else is the box's while open.
    if (d.state === "idle" || e.type === "up") return false;
    if (e.type === "down") held.add(e.key);
    if (d.state === "choosing") {
      // The wheel steps through the choices; everything else is the menu's (focus, hover, tap, OK, Back).
      if (e.type === "wheel") choices.handle({ type: "down", key: e.dy > 0 ? "down" : "up" });
      else choices.handle(e);
      return true;
    }
    if (!advances(e)) return true;
    if (d.state === "typing") complete();
    else if (d.state === "waiting") { if (last()) finish(doneValue); else turn(d.page + 1); }
    return true; // thinking: swallowed
  }

  function update(dt) {
    t += dt;
    choices?.update(dt);
    S.skin?.update?.(dt);
    if (d.state !== "typing") return;
    const before = Math.floor(d.chars), target = reduced() ? len() : Math.min(len(), d.chars + (speed * dt) / 1000);
    d.chars = target;
    const text = d.pages[d.page].text;
    // One sound per update at most (the newest character), none with reduced motion.
    if (!reduced()) for (let i = Math.floor(target) - 1; i >= before; i--) if (text[i].trim()) { o.onChar?.(text[i], i); break; }
    if (d.chars >= len()) complete();
  }

  function draw(ctx, viewW, viewH) {
    vw = viewW; ctxNow = ctx;
    if (d.state === "idle") return;
    if (source !== null && d.state !== "thinking" && (boxW() !== pagedW || (!pagedExact && ctx))) reflow();
    const p = S.padding, lh = measure(S.font, "x", { ctx }).height, nameFont = S.nameFont ?? S.font;
    const nameH = d.speaker ? measure(nameFont, d.speaker, { ctx }).height + p / 2 : 0;
    const w = boxW(), h = o.h ?? 2 * p + nameH + perPage * lh;
    const x = Math.round(o.x ?? (viewW - w) / 2), y = Math.round(o.y ?? viewH - h - margin);
    ctx.save();
    // Bitmap fonts and pixel skins stay crisp: nearest-neighbour scaling.
    if (typeof S.font === "object" || S.pixelated) ctx.imageSmoothingEnabled = false;
    boxFill(ctx, { x, y, w, h }, S, S.background, "normal");
    if (d.speaker) drawText(ctx, nameFont, d.speaker, x + p, y + p, { color: S.nameColor ?? S.accent });
    const ty = y + p + nameH;
    if (d.state === "thinking") {
      drawText(ctx, S.font, ".".repeat(reduced() ? 3 : 1 + (Math.floor(t / DOTS_MS) % 3)), x + p, ty, { color: S.color });
    } else {
      let left = Math.floor(d.chars);
      d.pages[d.page].lines.forEach((line, i) => {
        if (left <= 0) return;
        drawText(ctx, S.font, line.slice(0, left), x + p, Math.round(ty + i * lh), { color: S.color });
        left -= line.length + 1; // the joining newline
      });
    }
    if (d.state === "waiting" && (reduced() || Math.floor(t / BLINK_MS) % 2 === 0)) {
      const s = Math.max(8, Math.round(lh / 2)), mx = x + w - p - s, my = y + h - p - s;
      ctx.fillStyle = S.moreColor ?? S.color;
      ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(mx + s, my); ctx.lineTo(mx + s / 2, my + s * 0.75); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
    // The choices sit above the box's right end, like a classic RPG's.
    if (choices) choices.draw(ctx, viewW, y);
  }

  return d;
}
