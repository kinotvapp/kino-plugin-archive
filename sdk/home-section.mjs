// A section or a cover of the phone's Home in the kit (apiVersion 44, contract.homeSections): what `run.mjs homeSection` hands the
// plugin, the events its tree sends, what in it does nothing there and about how tall Kino draws it.
import { contract } from "./contract.mjs";
import { childNodes, fakeScreenContext, resolveResponsive } from "./screen.mjs";

/**
 * What Kino hands `homeSection(context)`: contract.homeSections.requestFields, `state` with an empty one's shape, as `screen` gets it.
 * [id] and [tab] (the section's first one when not given) must be the manifest's: throws what is wrong with them. [opts]: `state`
 * and `context` merged over it (`--state`, `--context`, `--lang`) and `light`.
 */
export function homeSectionContext(manifest, id, { tab = null, light = false, state = null, context = null } = {}) {
  const section = manifest.homeSections.find((s) => s.id === id);
  const all = manifest.homeSections.map((s) => s.id).join(", ");
  if (!section) throw new Error(id === undefined ? `homeSection needs the id of a section: ${all}` : `the manifest declares no home section "${id}": ${all}`);
  if (tab !== null && !section.tabs.includes(tab)) throw new Error(`the section "${id}" is not for the tab "${tab}": ${section.tabs.join(", ")}`);
  const base = fakeScreenContext(context ?? {});
  return { id, tab: tab ?? section.tabs[0], state: { ...base.state, ...state }, lang: base.lang, light, size: base.size, device: "phone" };
}

/** What never fires in a section: holding a finger on it opens the Home's editor, and only the person's touch calls the plugin. */
const SILENT = ["onLongPress", "onExpire"];

/** The names of the events the tree [root] sends its plugin (`homeSectionEvent`): a tap's, a field's, a list's end. */
export function eventNames(root) {
  const names = new Set();
  JSON.stringify(root, (k, v) => {
    if (SILENT.includes(k)) return undefined;
    if ((k === "event" || /^on[A-Z]/.test(k)) && v !== null && typeof v === "object" && typeof v.name === "string") names.add(v.name);
    return v;
  });
  return [...names];
}

/** What the tree [root] asks for and the Home does not do: a `go` kept for the plugin's own screen, an action that never fires. */
export function unheard(root) {
  const found = new Set();
  JSON.stringify(root, (k, v) => {
    if (v === null || typeof v !== "object") return v;
    if (SILENT.includes(k)) { found.add(k); return undefined; }
    if (k === "go") for (const name of Object.keys(v)) if (contract.homeSections.goOnlyFromScreen.includes(name)) found.add(`go.${name}`);
    return v;
  });
  return [...found];
}

// ---------- about how tall ----------

// The renderer's own numbers (ScreenNodeView, ScreenTitleViews, ScreenTask17Views, ScreenExtraViews, the kit's type scale in Theme.kt):
// each text style's size and line, a title card's width, a QR's side, in dp.
const TYPE = { hero: [72, 72], h1: [34, 40], h2: [24, 30], h3: [20, 26], h4: [16, 22], h5: [14, 20], label: [14, 20], p: [13, 19], caption: [12, 16] };
const SHAPES = { "16:9": 16 / 9, "2:3": 2 / 3, "1:1": 1, banner: 4 };
const CARDS = { small: 96, medium: 120, large: 160 };
const QRS = { small: 160, medium: 200, large: 240 };
/** What holds one line, or a shape of its own whatever it says. */
const FIXED = { divider: 1, icon: 24, badge: 20, loading: 20, button: 48, dropdown: 64, toggle: 48, checkbox: 48, slider: 68, stepper: 72, tabs: 48, emptyState: 144, errorState: 144 };

const sum = (list) => list.reduce((a, b) => a + b, 0);
const most = (list) => Math.max(0, ...list);
const sides = (edges, ...which) => (edges ? sum(which.map((s) => edges[s] ?? 0)) : 0);
const shapeOf = (aspect) => SHAPES[aspect] ?? (typeof aspect === "string" ? aspect.split(":").reduce((w, h) => w / h) : 16 / 9);
/** An average letter is half as wide as its size. */
const lettersWide = (text, style) => text.length * TYPE[style][0] * 0.5;
const poster = (width) => width * 1.5 + 26;

function textTall(text, style, width, maxLines = null) {
  const lines = sum(text.split("\n").map((l) => Math.max(1, Math.ceil(lettersWide(l, style) / Math.max(width, 1)))));
  return Math.min(lines, maxLines ?? lines) * TYPE[style][1];
}

function stackTall(nodes, width, gap) {
  const tall = nodes.filter((n) => !n.hidden).map((n) => nodeTall(n, width));
  return sum(tall) + gap * Math.max(0, tall.length - 1);
}

/** [talls] as cells of [columns] a line, each line as tall as its tallest. */
function linesTall(talls, columns, gap) {
  const lines = [];
  for (let i = 0; i < talls.length; i += columns) lines.push(most(talls.slice(i, i + columns)));
  return sum(lines) + gap * Math.max(0, lines.length - 1);
}

const cellWide = (width, columns, gap) => (width - gap * (columns - 1)) / columns;

/** How wide a row's child is before what is left is shared out: its own width, or as wide as [room] when it takes all it gets. */
function nodeWide(n, room) {
  const s = n.style, around = sides(s.margin, "start", "end") + sides(s.padding, "start", "end");
  if (typeof s.w === "number") return s.w + sides(s.margin, "start", "end");
  switch (n.type) {
    case "text": return Math.min(room, lettersWide(n.text, n.variant) + around);
    case "badge": return lettersWide(n.text, "caption") + 12;
    case "image": return typeof s.h === "number" ? s.h * shapeOf(n.aspect) : room;
    case "button": return n.variant === "icon" ? 48 : lettersWide(n.label, "label") + 48;
    case "icon": return 24 + around;
    case "avatar": return n.radius * 2;
    case "spacer": return 16;
    case "col": return Math.min(room, most(n.children.filter((c) => !c.hidden).map((c) => nodeWide(c, room))) + around);
    default: return room;
  }
}

function rowTall(n, width) {
  const kids = n.children.filter((c) => !c.hidden), gap = n.style.gap ?? 0;
  if (n.stackOnNarrow) return stackTall(kids, width, gap);
  if (n.wrap) {
    // Twelve columns: a child without a span takes its own width; what does not fit starts another line.
    const lines = [];
    let left = 0;
    for (const c of kids) {
      const w = typeof c.style.span === "number" ? (width * c.style.span) / 12 : nodeWide(c, width);
      if (!lines.length || w > left + 1) { lines.push([]); left = width; }
      lines[lines.length - 1].push(nodeTall(c, w));
      left -= w + gap;
    }
    return sum(lines.map(most)) + gap * Math.max(0, lines.length - 1);
  }
  const room = Math.max(0, width - gap * Math.max(0, kids.length - 1));
  const flex = sum(kids.map((c) => c.style.weight ?? 0));
  const left = Math.max(0, room - sum(kids.filter((c) => c.style.weight === null).map((c) => nodeWide(c, room))));
  return most(kids.map((c) => nodeTall(c, c.style.weight === null ? nodeWide(c, room) : (left * c.style.weight) / flex)));
}

function ownTall(n, width) {
  const s = n.style, gap = s.gap ?? 0;
  switch (n.type) {
    case "text": return textTall(n.text, n.variant, width, n.maxLines);
    case "image": return (typeof s.w === "number" ? s.w : width) / shapeOf(n.aspect);
    case "col": case "form": return stackTall(n.children, width, gap);
    case "card": return n.flush || s.padding ? stackTall(n.children, width, s.gap ?? 8) : stackTall(n.children, width - 32, s.gap ?? 8) + 32;
    case "row": return rowTall(n, width);
    case "scroll": return n.horizontal ? most(n.children.filter((c) => !c.hidden).map((c) => nodeTall(c, nodeWide(c, width)))) : stackTall(n.children, width, gap);
    case "box": return most(n.children.filter((c) => !c.hidden && c.style.positioned === null).map((c) => nodeTall(c, width)));
    case "grid": return linesTall(n.children.filter((c) => !c.hidden).map((c) => nodeTall(c, cellWide(width, n.columns, gap))), n.columns, gap);
    case "list": {
      const items = n.items.length ? n.items : n.empty ? [n.empty] : [];
      return linesTall(items.filter((c) => !c.hidden).map((c) => nodeTall(c, cellWide(width, n.columns, gap))), n.columns, gap);
    }
    case "spacer": return 16;
    case "progress": return n.label ? 24 : 4;
    case "avatar": return n.radius * 2;
    case "listTile": return n.dense ? 48 : n.subtitle ? 72 : 56;
    case "heroCard": return 240;
    case "titleCard": return poster(CARDS[n.size]);
    // Kino's own row: its title over the cards.
    case "titleRail": return 46 + poster(CARDS[n.size]);
    case "titleGrid": return linesTall(n.items.map(() => poster(cellWide(width, n.columns, s.gap ?? 12))), n.columns, s.gap ?? 12);
    case "banner": return 32 + (n.title ? 22 : 0) + textTall(n.text, "p", width - 80);
    case "chips": return Math.ceil(sum(n.options.map((o) => lettersWide(o.label, "label") + 40)) / width) * 52;
    case "radioGroup": return 20 + n.options.length * 40;
    case "accordion": return sum(n.items.map((it) => 46 + (it.open ? 24 + stackTall(it.children, width - 24, 8) : 0)));
    case "steps": return sum(n.items.map((it) => 48 + stackTall(it.children, width - 56, 8)));
    case "table": return n.rows.length * 36;
    case "skeleton": return n.shape === "block" ? 80 : n.shape === "circle" ? 48 : n.lines * 20 + (n.shape === "card" ? 180 : 0);
    case "qr": return QRS[n.size];
    // The pages and Kino's dots under them, or its bar over them.
    case "pageView": case "pages": return most(childNodes(n).filter((c) => !c.hidden).map((c) => nodeTall(c, width))) + 18;
    default: return FIXED[n.type] ?? 48;
  }
}

function nodeTall(n, width) {
  const s = n.style, margin = sides(s.margin, "top", "bottom");
  if (typeof s.h === "number") return s.h + margin;
  const inner = (typeof s.w === "number" ? s.w : width - sides(s.margin, "start", "end")) - sides(s.padding, "start", "end");
  const tall = Math.max(ownTall(n, Math.max(inner, 1)) + sides(s.padding, "top", "bottom"), typeof s.minH === "number" ? s.minH : 0);
  return (typeof s.maxH === "number" ? Math.min(tall, s.maxH) : tall) + margin;
}

/** The phone the guess is for, in dp. */
export const PHONE_WIDTH = 400;

/**
 * About how tall Kino draws [root] on a phone [width] dp wide, in dp. A guess: a text wraps by an average letter and a picture takes
 * the shape it declares, so a plugin close to its limit looks at it in the app.
 */
export function approxHeight(root, width = PHONE_WIDTH) {
  const drawn = resolveResponsive(root, "phone", "compact");
  return drawn === null || drawn.hidden ? 0 : Math.round(nodeTall(drawn, width));
}
