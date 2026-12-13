// Kino plugin: Internet Archive (archive.org) — public-domain films and classic TV.
// Declared hosts: archive.org and *.archive.org (downloads redirect to a storage node such as
// dn720705.ca.archive.org).

const BASE = "https://archive.org";
const FIELDS = ["identifier", "title", "year", "description"];
const VALID_ID = /^[A-Za-z0-9._-]{1,100}$/;
const PLAYABLE_EXT = /\.(mp4|m4v|webm)$/i;
const SUBTITLE_EXT = /\.(vtt|srt)$/i;
// Preferred playable files, best first (archive.org's "format" field, lowercased).
const FORMAT_RANK = ["h.264", "h.264 hd", "mpeg4", "512kb mpeg4"];
// Only items that have a video `resolve` can play. mediatype:movies alone is not enough: some items (removed or "dark" ones) keep
// the movies mediatype but hold no video file, and "Ver ahora" on them fails with "este item no tiene video". `format` is archive.org's
// own list of the file formats an item holds, so asking for the playable ones leaves those items out of every list.
const PLAYABLE = 'format:("h.264" OR "MPEG4" OR "512Kb MPEG4" OR "h.264 HD" OR "WebM")';
const MOVIES = "mediatype:(movies) AND " + PLAYABLE;
const FILMS = "collection:(feature_films) AND " + MOVIES;
const TV = "collection:(classic_tv) AND " + MOVIES;
const CARTOONS = "collection:(animationandcartoons) AND " + MOVIES;

// kino.log never breaks what it reports on: in Kino 0.9.43 release builds a call to it threw (an R8 rename),
// which would turn one failed row or title into a failed Home or search.
function log(...args) {
  try {
    kino.log(...args);
  } catch {
    // nothing to do: the log line is lost, the result is not
  }
}

function advancedUrl(query, rows, page = 1, sort = "downloads desc") {
  const parts = ["q=" + encodeURIComponent(query)];
  for (const f of FIELDS) parts.push("fl%5B%5D=" + f);
  parts.push("sort%5B%5D=" + encodeURIComponent(sort), "rows=" + rows, "page=" + page, "output=json");
  return BASE + "/advancedsearch.php?" + parts.join("&");
}

// Throws only AFTER its first await: in Kino a throw before a function's first await can't be
// caught by its caller.
async function getJson(url) {
  const r = await kino.fetch(url);
  if (!r.ok) throw new Error("archive.org respondió " + r.status);
  return r.json();
}

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

function toItem(doc, kind) {
  const description = [].concat(doc.description || []).join(" ").replace(/<[^>]*>/g, "").trim();
  return {
    id: doc.identifier,
    ref: doc.identifier,
    title: String(first(doc.title) || doc.identifier),
    kind,
    year: doc.year ? String(first(doc.year)) : undefined,
    poster: BASE + "/services/img/" + encodeURIComponent(doc.identifier),
    overview: description ? description.slice(0, 400) : undefined,
  };
}

async function docs(query, rows, page = 1, sort) {
  const data = await getJson(advancedUrl(query, rows, page, sort));
  // A query archive.org can't parse still answers 200, with {"error": ...} instead of "response".
  if (!data.response) throw new Error("archive.org no entendió la búsqueda");
  return data.response.docs.filter((d) => VALID_ID.test(d.identifier));
}

// ---- The person's own addresses (Configurar: the "sources" list) ---------------------------------------
const NEWEST = "addeddate desc";

// One address: a collection or item (archive.org/details/<id>) or a search (archive.org/search?query=...).
// Anything else, or another site, is left out: the plugin only ever talks to archive.org.
function parseSource(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.hostname !== "archive.org" && !u.hostname.endsWith(".archive.org")) return null;
  const details = /^\/details\/([^/?#]+)/.exec(u.pathname);
  if (details) {
    const id = decodeURIComponent(details[1]);
    return VALID_ID.test(id) ? { kind: "details", id } : null;
  }
  if (u.pathname === "/search") {
    const q = (u.searchParams.get("query") || u.searchParams.get("q") || "").trim();
    if (q) return { kind: "search", query: q };
  }
  return null;
}

// Six url/cat slot pairs (url1, cat1 ... url6, cat6): plain settings every Kino since apiVersion 1 understands, so the
// plugin installs on Kino versions without list settings (the `sources` list of 1.3.0-1.4.1 needed apiVersion 4).
// Kino hands a plugin only the settings its manifest declares, so an old stored list never reaches this code.
const SLOTS = 6;
function sources() {
  const out = [];
  for (let i = 1; i <= SLOTS; i++) {
    const s = parseSource(kino.config.get("url" + i));
    // `id` is the archive.org identifier; `key` is this address's slot; `category` is the optional row name the person gave it.
    if (s) out.push({ ...s, key: "src" + i, category: String(kino.config.get("cat" + i) || "").trim().slice(0, 60) });
  }
  return out;
}

// What a details address lists: the videos of a collection, or, when nothing is filed under it, that one item.
// Asked once per address for as long as the runtime lives.
const scopes = new Map();
async function scopeInfo(source) {
  if (source.kind === "search") return { query: "(" + source.query + ") AND " + MOVIES, item: false };
  if (!scopes.has(source.key)) {
    const collection = "collection:(" + source.id + ") AND " + MOVIES;
    const inside = await docs(collection, 1);
    scopes.set(source.key, inside.length ? { query: collection, item: false } : { query: "identifier:(" + source.id + ") AND mediatype:(movies)", item: true });
  }
  return scopes.get(source.key);
}

async function scopeOf(source) {
  return (await scopeInfo(source)).query;
}

// An item address with several videos shows one card per video (a single video stays the item's one card). The card's id is
// `<identifier>~<n>` (an id cannot hold `|`); its ref is `<identifier>|<file>`, which `resolve` already plays.
const MAX_VIDEO_CARDS = 100;
async function videoCards(identifier, doc) {
  const meta = await metadata(identifier);
  const originals = videoOriginals(meta.files);
  if (originals.length < 2) return [];
  const base = toItem(doc || { identifier, title: first(meta.metadata && meta.metadata.title) }, "movie");
  return originals.slice(0, MAX_VIDEO_CARDS).map((f, i) => ({
    ...base,
    id: identifier + "~" + (i + 1),
    ref: identifier + "|" + f.name,
    title: (base.title + " · " + episodeTitle(f)).slice(0, 200),
  }));
}

// The cards of a list of archive.org docs: the ones that are an item address with several videos are expanded.
async function cardsOf(found, sourceList) {
  const itemIds = new Set();
  for (const s of sourceList) if (s.kind === "details" && (await scopeInfo(s)).item) itemIds.add(s.id);
  const out = [];
  for (const d of found) {
    let parts = [];
    if (itemIds.has(d.identifier)) {
      try {
        parts = await videoCards(d.identifier, d);
      } catch (e) {
        log("videos of", d.identifier, "failed", e.message);
      }
    }
    if (parts.length) out.push(...parts);
    else out.push(toItem(d, "movie"));
  }
  return out;
}

async function titleOf(source) {
  if (source.kind === "search") return ("Búsqueda: " + source.query).slice(0, 80);
  try {
    const data = await getJson(BASE + "/metadata/" + encodeURIComponent(source.id) + "/metadata");
    const title = first(data && data.result && data.result.title);
    if (title) return String(title).slice(0, 80);
  } catch (e) {
    log("title failed", source.id, e.message);
  }
  return source.id;
}

// The Home rows the addresses make: an address with a category joins the row of that category (same name, any capitals; the
// row keeps the first spelling and is keyed by the first address's slot); an address without one is a row of its own.
function ownRows() {
  const out = [];
  const byCategory = new Map();
  for (const s of sources()) {
    if (!s.category) {
      out.push({ key: s.key, title: null, sources: [s] });
      continue;
    }
    const name = s.category.toLowerCase();
    if (!byCategory.has(name)) {
      const row = { key: "cat" + s.key.slice(3), title: s.category, sources: [] };
      byCategory.set(name, row);
      out.push(row);
    }
    byCategory.get(name).sources.push(s);
  }
  return out;
}

// One archive.org query for a whole row (or for every address, in a search): its addresses' scopes, joined.
async function queryOf(sourceList) {
  const scopesOf = [];
  for (const s of sourceList) scopesOf.push(await scopeOf(s));
  return scopesOf.length === 1 ? scopesOf[0] : scopesOf.map((x) => "(" + x + ")").join(" OR ");
}

// Letters, digits and apostrophes inside words only: any other character can be query syntax to
// advancedsearch (a stray "/", "-", "&" or "'" makes it answer {"error": ...}). So are the words
// and/or/not in any case (a dangling one is an error too); dropping them never changes which
// titles match. Word edges are spelled out with \p{} classes: \b is ASCII-only, so it would cut
// the "or" out of "Señor".
function cleanTitle(raw) {
  return String(raw || "")
    .replace(/[^\p{L}\p{M}\p{N}' ]+/gu, " ")
    .replace(/(?<![\p{L}\p{M}\p{N}])'|'(?![\p{L}\p{M}\p{N}])/gu, " ")
    .replace(/(?<![\p{L}\p{M}\p{N}])(and|or|not)(?![\p{L}\p{M}\p{N}])/giu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Lowercase letters and digits only, accents folded: how a title and an identifier are compared.
function squash(text) {
  const lower = String(text || "").toLowerCase();
  return (typeof lower.normalize === "function" ? lower.normalize("NFKD") : lower).replace(/[^a-z0-9]/g, "");
}

// How many forms of the title are asked of archive.org: what was typed, the original title and at
// most two of Kino's other titles. Each form is two requests (films and TV), all sent at once, so a
// search stays far under the 60 requests and 15 seconds of one call.
const MAX_FORMS = 4;

// The forms of the title archive.org is asked, best first, one per distinct text: `q`, then
// `originalTitle`, then `altTitles`. Each is cut to its head (kino.rank.shortQuery: up to the first
// ":", "," ...), because archive.org's title search wants every word, and a subtitle Kino's title
// has ("Nosferatu, el vampiro") is rarely in archive.org's.
function titleForms(query) {
  const out = [];
  const seen = new Set();
  const given = [query.q, query.originalTitle].concat(Array.isArray(query.altTitles) ? query.altTitles : []);
  for (const raw of given) {
    if (out.length >= MAX_FORMS) break;
    if (typeof raw !== "string" || !raw.trim()) continue;
    const text = cleanTitle(kino.rank.shortQuery(raw));
    const key = squash(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

// With the year known, what is from that year (give or take one) goes first, then what has no
// year, then the rest. Only an order: archive.org's years are often an upload's, and a remake is
// still a real answer. Stable, so archive.org's own order (most downloaded) stays among equals.
function byYear(items, year) {
  const wanted = Number(year) || 0;
  if (!wanted) return items;
  const place = (item) => {
    const y = parseInt(item.year, 10);
    if (!y) return 1;
    return Math.abs(y - wanted) <= 1 ? 0 : 2;
  };
  return items.map((item, i) => ({ item, i, p: place(item) })).sort((a, b) => a.p - b.p || a.i - b.i).map((x) => x.item);
}

export async function search(query) {
  const forms = titleForms(query);
  if (!forms.length) return [];
  const text = forms[0];
  const titleQuery = (form) => "title:(" + form + ")";
  const anyTitle = forms.length === 1 ? titleQuery(text) : "(" + forms.map(titleQuery).join(" OR ") + ")";
  // Both collections are always searched: `type` is only a hint. Kino sends it from TMDB's movie/tv
  // split, which does not line up with archive.org's (public-domain films and classic TV are mixed,
  // and a title can be in both), so filtering by it lost real matches. It only decides which group
  // comes first.
  const groups = [
    { kind: "movie", where: FILMS },
    { kind: "series", where: TV },
  ];
  if (query.type === "series") groups.reverse();
  const out = [];
  const seen = new Set();
  // What is inside the person's own addresses comes first, as archive.org lists it: the person chose
  // those addresses, so nothing there is ranked away.
  const mine = sources();
  if (mine.length) {
    try {
      const hits = (await docs(anyTitle + " AND (" + (await queryOf(mine)) + ")", 25)).filter((d) => !seen.has(d.identifier));
      for (const card of await cardsOf(hits, mine)) {
        if (seen.has(card.id)) continue;
        seen.add(card.id);
        out.push(card);
      }
      // An item address with several videos is also searched by its videos' own titles.
      const wordLists = forms.map((f) => f.toLowerCase().split(" "));
      for (const s of mine) {
        if (s.kind !== "details" || !(await scopeInfo(s)).item) continue;
        for (const card of await videoCards(s.id)) {
          const title = card.title.toLowerCase();
          if (seen.has(card.id) || !wordLists.some((words) => words.every((w) => title.includes(w)))) continue;
          seen.add(card.id);
          out.push(card);
        }
      }
    } catch (e) {
      log("search in the person's addresses failed", e.message);
    }
  }
  // Every form in both collections, all at once. A form archive.org fails on is left out; only when
  // every one fails does the search fail.
  const asks = [];
  for (const group of groups) {
    for (const form of forms) {
      asks.push(
        (async () => {
          try {
            return { group, found: await docs(titleQuery(form) + " AND " + group.where, 25) };
          } catch (e) {
            return { group, error: e };
          }
        })()
      );
    }
  }
  const answers = await Promise.all(asks);
  if (answers.every((a) => a.error)) throw answers[0].error;
  const found = [];
  for (const a of answers) {
    if (a.error) {
      log("search failed for one title", a.error.message);
      continue;
    }
    for (const d of a.found) {
      // An item can be in both collections, or be found by several forms: it is listed once, as the
      // kind of the group that came first.
      if (seen.has(d.identifier)) continue;
      seen.add(d.identifier);
      found.push(toItem(d, a.group.kind));
    }
  }
  // Ranked against every title Kino knows for the work and every form asked: what shares most of
  // their words first, a near-miss dropped. An item whose identifier is one of those titles exactly
  // ("nosferatu" for "Nosferatu") always stays.
  const titles = [query.q, query.originalTitle]
    .concat(Array.isArray(query.altTitles) ? query.altTitles : [], forms)
    .filter((t) => typeof t === "string" && t.trim());
  const exact = new Set(titles.map(squash).filter(Boolean));
  const relevant = new Set(kino.rank.filterRelevant(found, titles));
  const kept = found.filter((item) => relevant.has(item) || exact.has(squash(item.id)));
  return out.concat(kino.rank.sortBySimilarity(byYear(kept, query.year), titles));
}

// Home rows; each one's id is also its "Ver más" ref (the browse capability).
const ROWS = [
  { id: "films", title: "Películas de dominio público", query: FILMS, kind: "movie" },
  { id: "tv", title: "Televisión clásica", query: TV, kind: "series" },
  { id: "cartoons", title: "Animación clásica", query: CARTOONS, kind: "movie" },
];
const ROW_SIZE = 30;
const PAGE_SIZE = 50;

export async function home() {
  const out = [];
  // The person's own addresses, newest first, before the plugin's own rows.
  for (const row of ownRows()) {
    try {
      const found = await docs(await queryOf(row.sources), ROW_SIZE, 1, NEWEST);
      if (found.length) out.push({ id: row.key, title: row.title || (await titleOf(row.sources[0])), ref: row.key, items: await cardsOf(found, row.sources) });
    } catch (e) {
      log("home row failed", row.key, e.message);
    }
  }
  for (const row of ROWS) {
    try {
      const found = await docs(row.query, ROW_SIZE);
      out.push({ id: row.id, title: row.title, ref: row.id, items: found.map((d) => toItem(d, row.kind)) });
    } catch (e) {
      log("home row failed", row.id, e.message);
    }
  }
  return out;
}

// "Ver más" on a Home row: the same query, a page at a time. The cursor is the next page number.
export async function browse(ref, cursor) {
  await null; // the checks below may throw: never before the first await
  const own = ownRows().find((r) => r.key === ref);
  const row = own || ROWS.find((r) => r.id === ref);
  if (!row) throw kino.error("not_found", "esa fila ya no existe");
  const page = cursor ? Number(cursor) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 100) throw kino.error("not_found", "página inválida");
  const found = own ? await docs(await queryOf(own.sources), PAGE_SIZE, page, NEWEST) : await docs(row.query, PAGE_SIZE, page);
  return { items: own ? await cardsOf(found, own.sources) : found.map((d) => toItem(d, row.kind)), next: found.length === PAGE_SIZE ? String(page + 1) : undefined };
}

async function metadata(id) {
  const data = await getJson(BASE + "/metadata/" + encodeURIComponent(id));
  if (!data || !Array.isArray(data.files)) throw new Error("archive.org no tiene ese item");
  return data;
}

// "Season 2" after "Season 10" is wrong; compare digit runs as numbers.
function natural(a, b) {
  const x = a.split(/(\d+)/);
  const y = b.split(/(\d+)/);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (i % 2 === 1) return Number(x[i]) - Number(y[i]);
    return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}

// A video is an original file something playable exists for: itself (mp4/m4v/webm) or a derivative
// made from it (its `original` field). The extension of the original tells nothing: real items
// hold .avi, .mpg, .mkv and .divx originals next to their derived mp4.
function videoOriginals(files) {
  const playable = new Set();
  for (const f of files) {
    if (!PLAYABLE_EXT.test(f.name)) continue;
    const from = f.source === "original" ? f.name : f.original;
    if (from) playable.add(from);
  }
  return files
    .filter((f) => f.source === "original" && playable.has(f.name))
    .sort((a, b) => natural(a.name, b.name));
}

function stem(name) {
  return name.replace(/\.[^./]+$/, "");
}

function rank(f) {
  const i = FORMAT_RANK.indexOf(String(f.format || "").toLowerCase());
  return i === -1 ? FORMAT_RANK.length : i;
}

function bestPlayable(files, original) {
  const family = files.filter((f) => (f.name === original.name || f.original === original.name) && PLAYABLE_EXT.test(f.name));
  family.sort((a, b) => rank(a) - rank(b));
  return family[0] || null;
}

function downloadUrl(id, name) {
  return BASE + "/download/" + encodeURIComponent(id) + "/" + name.split("/").map(encodeURIComponent).join("/");
}

function subtitlesFor(id, files, original) {
  const base = stem(original.name) + ".";
  return files
    .filter((f) => SUBTITLE_EXT.test(f.name) && f.name.startsWith(base))
    .map((f) => ({
      lang: /[._](es|spa|spanish)[._]/i.test(f.name) ? "es" : "en",
      url: downloadUrl(id, f.name),
      format: /\.srt$/i.test(f.name) ? "srt" : "vtt",
    }));
}

function numbering(originals) {
  const found = originals.map((f) => /S(\d{1,3})E(\d{1,4})/i.exec(f.name));
  if (found.every((m) => m)) return found.map((m) => ({ season: Number(m[1]), number: Number(m[2]) }));
  return originals.map((_, i) => ({ season: 1, number: i + 1 }));
}

function episodeTitle(f) {
  if (f.title) return String(f.title);
  const name = stem(f.name.split("/").pop());
  const m = /S\d{1,3}E\d{1,4}\s*-\s*(.+)$/i.exec(name);
  return m ? m[1] : name;
}

export async function episodes(ref) {
  const meta = await metadata(ref);
  const originals = videoOriginals(meta.files);
  const numbers = numbering(originals);
  return {
    series: {
      title: String(first(meta.metadata && meta.metadata.title) || ref),
      poster: BASE + "/services/img/" + encodeURIComponent(ref),
    },
    episodes: originals.map((f, i) => ({
      season: numbers[i].season,
      number: numbers[i].number,
      ref: ref + "|" + f.name,
      title: episodeTitle(f),
    })),
  };
}

export async function resolve(ref) {
  const cut = ref.indexOf("|");
  const id = cut === -1 ? ref : ref.slice(0, cut);
  const wanted = cut === -1 ? null : ref.slice(cut + 1);
  const meta = await metadata(id);
  const originals = videoOriginals(meta.files);
  const original = wanted ? originals.find((f) => f.name === wanted) : originals[0];
  if (!original) throw new Error("este item no tiene video");
  const file = bestPlayable(meta.files, original);
  if (!file) throw new Error("no hay una versión que se pueda reproducir (mp4 o webm)");
  const seconds = Number(file.length || original.length || 0);
  return {
    url: downloadUrl(id, file.name),
    mime: /\.webm$/i.test(file.name) ? "video/webm" : "video/mp4",
    subtitles: subtitlesFor(id, meta.files, original),
    durationMs: seconds > 0 ? Math.round(seconds * 1000) : undefined,
  };
}

// =====================================================================================================================
// THE SCREEN (apiVersion 14+): a mini-app inside Kino. Everything above is the catalogue (search, home...); everything
// below only DESCRIBES a screen. Three ideas to keep in mind while you read it:
//   1. `screen()` is a pure view: it gets the state and returns a tree of nodes. No network in it.
//   2. `screenEvent()` reacts (a tap, a typed text) and answers with a `state` patch; Kino then calls `screen()` again.
//   3. Kino keeps the state (max 64 KB), so we store titles in a COMPACT form and rebuild the full card on every render.
// It reuses the catalogue code on purpose: `docs()`, `toItem()`, `search()`, `ownRows()`... one source of truth.
// =====================================================================================================================

// Texts come in Spanish and English: `tw("hola", "hello")` gives { text, textEn }; `tw(es, en, "labelText")` gives labelText/labelTextEn.
const tw = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });

// ---- The tabs: the same collections `home` and `browse` already use (ROWS), plus two of the person's own ---------------
const TAB_NAMES = {
  films: ["Películas", "Films"],
  tv: ["TV clásica", "Classic TV"],
  cartoons: ["Animación", "Animation"],
  mine: ["Mis direcciones", "My addresses"],
  list: ["Mi lista", "My list"],
};
// "Mis direcciones" shows only when the person filled addresses in Configurar; "Mi lista" is always there.
function screenTabs() {
  return [...ROWS.map((r) => r.id), ...(sources().length ? ["mine"] : []), "list"];
}

// ---- Compact titles: [identifier, title, year, kind, ref?, overview?] -----------------------------------------------------
// The state may hold 64 KB, so a title is a short array and `card()` rebuilds the KinoItem Kino's cards want.
const compact = (c, overview) => [c.id, c.title.slice(0, 80), c.year || "", c.kind, c.ref === c.id ? "" : c.ref, overview || ""];
const card = ([id, title, year, kind, ref]) => ({
  id,
  ref: ref || id,
  title,
  kind,
  ...(year ? { year } : {}),
  poster: BASE + "/services/img/" + encodeURIComponent((ref || id).split("|")[0]), // archive.org draws the thumbnail of any item
});
// What `go.title` and `go.play` need to open a title in Kino (and play it through our own `resolve`).
const goTitle = (c) => ({ ref: c.ref, kind: c.kind, id: c.id, title: c.title });

// ---- Loading a tab (only in screenEvent) ----------------------------------------------------------------------------------
const RAIL_SIZE = 20;
const DECADES = [1930, 1940, 1950];
const tabCache = new Map(); // the runtime may close when idle: the state, not this, is the source of truth; this only saves requests

// A collection tab = the carousel + five rails, asked all at once. A rail that fails is left out; only if all fail the tab fails.
async function loadCollection(row) {
  const asks = [
    { id: "top", title: "Más vistos", titleEn: "Most watched", query: row.query },
    { id: "new", title: "Recién agregados", titleEn: "Recently added", query: row.query, sort: NEWEST },
    // `year:[a TO b]` is archive.org's own range syntax: a decade per rail.
    ...DECADES.map((d) => ({ id: "d" + d, title: "Años " + (d % 100), titleEn: "The " + (d % 100) + "s", query: row.query + " AND year:[" + d + " TO " + (d + 9) + "]" })),
  ];
  const done = await Promise.allSettled(asks.map((a) => docs(a.query, RAIL_SIZE, 1, a.sort)));
  if (done.every((r) => r.status === "rejected")) throw done[0].reason;
  const rails = [];
  asks.forEach((a, i) => {
    const items = done[i].status === "fulfilled" ? done[i].value.map((d) => compact(toItem(d, row.kind))) : [];
    if (items.length) rails.push({ id: a.id, title: a.title, titleEn: a.titleEn, items });
  });
  const lead = done.find((r) => r.status === "fulfilled" && r.value.length);
  // The carousel: the six most downloaded, with a short description.
  const hero = lead ? lead.value.slice(0, 6).map((d) => { const t = toItem(d, row.kind); return compact(t, t.overview ? t.overview.slice(0, 140) : ""); }) : [];
  return { hero, rails };
}

// "Mis direcciones": one rail per address row (or category), exactly the rows `home` builds, each with its own "Ver más" ref.
async function loadMine() {
  const rows = ownRows();
  const done = await Promise.allSettled(
    rows.map(async (r) => {
      const found = await docs(await queryOf(r.sources), RAIL_SIZE, 1, NEWEST);
      const title = r.title || (await titleOf(r.sources[0]));
      return { id: r.key, title, titleEn: title, ref: r.key, items: (await cardsOf(found, r.sources)).map((c) => compact(c)) };
    })
  );
  if (done.length && done.every((r) => r.status === "rejected")) throw done[0].reason;
  return { hero: [], rails: done.filter((r) => r.status === "fulfilled" && r.value.items.length).map((r) => r.value) };
}

async function tabData(tab, fresh) {
  if (tab === "list") return null; // read from kino.storage at render time, no network
  if (fresh) tabCache.delete(tab);
  if (!tabCache.has(tab)) tabCache.set(tab, tab === "mine" ? await loadMine() : await loadCollection(ROWS.find((r) => r.id === tab)));
  return { tab, ...tabCache.get(tab) };
}

// What Kino does the moment a tab's answer lands: hide the skeleton the tap showed, show the tab's body again.
const LOADED = [{ hide: "tabLoading" }, { show: "tabContent" }];
async function tabPatch(tab, fresh) {
  try {
    return { state: { tab, data: await tabData(tab, fresh), error: false, slide: 0 }, ui: LOADED };
  } catch (e) {
    log("tab failed", tab, e.message);
    return { state: { tab, data: null, error: true }, ui: LOADED };
  }
}

// ---- "Mi lista": favourites kept in kino.storage (it survives closing the screen) ----------------------------------------
const MAX_FAVS = 60;
function favs() {
  try {
    const list = JSON.parse(kino.storage.get("favs") || "[]");
    return Array.isArray(list) ? list.filter((c) => Array.isArray(c) && typeof c[0] === "string") : [];
  } catch {
    return [];
  }
}
const saveFavs = (list) => kino.storage.set("favs", JSON.stringify(list.slice(0, MAX_FAVS)));

// ---- Pieces of the tree ---------------------------------------------------------------------------------------------------
const PAD = { compact: 12, expanded: 24 }; // per-size values: a phone gets 12 dp, a tablet or TV 24
const GRID = { compact: 3, medium: 4, expanded: 6 };
const HERO_H = { compact: 200, expanded: 240 };

const iconButton = (key, icon, es, en, onPressed, extra = {}) => ({ type: "IconButton", key, icon, ...tw(es, en, "labelText"), onPressed, ...extra });

// While something loads we draw its shape, never a blank: skeletons keep the page from jumping when data arrives.
const railSkeleton = (n) => ({
  type: "Column", key: "skel" + n, gap: 8,
  children: [
    { type: "Skeleton", shape: "line", width: 120 },
    // `sizes` draws a node only in those window classes: 3 cards on a phone, 6 on a tablet or TV
    { type: "Row", gap: 12, sizes: ["compact"], children: [1, 2, 3].map((i) => ({ type: "Skeleton", shape: "card", key: `sk${n}c${i}`, flex: 1 })) },
    { type: "Row", gap: 12, sizes: ["medium", "expanded"], children: [1, 2, 3, 4, 5, 6].map((i) => ({ type: "Skeleton", shape: "card", key: `sk${n}w${i}`, flex: 1 })) },
  ],
});
const tabSkeleton = (key, hidden) => ({
  type: "Column", key, gap: 16, ...(hidden ? { hidden: true } : {}),
  children: [{ type: "Skeleton", key: key + "Hero", shape: "block", height: HERO_H }, railSkeleton(key + 1), railSkeleton(key + 2), railSkeleton(key + 3)],
});
const gridSkeleton = (key, hidden) => ({
  type: "Column", key, ...(hidden ? { hidden: true } : {}),
  children: [{ type: "GridView", key: key + "Grid", columns: GRID, gap: 12, children: [0, 1, 2, 3, 4, 5].map((i) => ({ type: "Column", key: `${key}${i}`, gap: 8, children: [{ type: "Skeleton", shape: "block", height: 160 }, { type: "Skeleton", shape: "line", lines: 2 }] })) }],
});

// One carousel page: a heroCard with the two buttons every title needs (play it now / open its Kino page).
const slide = (c) => {
  const t = { id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3] };
  return {
    type: "heroCard", key: "slide-" + c[0], h: HERO_H, title: c[1],
    text: [c[2], c[5]].filter(Boolean).join(" · ") || undefined,
    image: card(c).poster,
    buttons: [
      { type: "ElevatedButton", key: "watch-" + c[0], icon: "play", ...tw("Ver ahora", "Watch now", "labelText"), onPressed: { go: { play: goTitle(t) } } },
      { type: "TextButton", key: "info-" + c[0], ...tw("Más info", "More info", "labelText"), onPressed: { go: { title: goTitle(t) } } },
    ],
  };
};

// The carousel autoplays (6 s) and reports the page it settled on, so the "Mi lista" button below knows which title it is for.
function heroNode(hero, state) {
  const at = Math.min(Math.max(Number(state.slide) || 0, 0), hero.length - 1);
  const inList = favs().some((f) => f[0] === hero[at][0]);
  const carousel = hero.length === 1 ? slide(hero[0]) : { type: "PageView", key: "hero" + hero.length, autoPlayMs: 6000, onPageChanged: "slide", children: hero.map(slide) };
  return { type: "Column", key: "heroBox", gap: 4, children: [
    carousel,
    { type: "Row", key: "heroActions", mainAxisAlignment: "end", children: [
      { type: "TextButton", key: "fav", icon: inList ? "check" : "add", ...(inList ? tw("En Mi lista", "In My list", "labelText") : tw("Añadir a Mi lista", "Add to My list", "labelText")), onPressed: { event: "fav", arg: hero[at][0] } },
    ] },
  ] };
}

// `size` small: ordinary poster cards (medium ones are huge for archive.org's landscape thumbnails); no `backdrop` on rail items, it is the carousel's.
const rail = (r) => ({ type: "titleRail", size: { compact: "small", medium: "medium", expanded: "medium" }, key: "rail-" + String(r.id).replace(/[^A-Za-z0-9_-]/g, "_"), title: r.title, titleEn: r.titleEn || r.title, ...(r.ref ? { ref: r.ref } : {}), items: r.items.map(card) });

// A friendly error with a way out: the person is never left on a dead end.
const failure = (key, retryEvent, retryArg) => ({
  type: "Column", key, gap: 12, crossAxisAlignment: "center", padding: 16,
  children: [
    { type: "errorState", key: key + "State", icon: "warning", ...tw("No pudimos cargar", "We could not load this", "title"), ...tw("archive.org no respondió. Revisa tu conexión e inténtalo otra vez.", "archive.org did not answer. Check your connection and try again.") },
    { type: "ElevatedButton", key: key + "Retry", icon: "refresh", ...tw("Reintentar", "Try again", "labelText"), onPressed: { event: retryEvent, ...(retryArg ? { arg: retryArg } : {}) } },
  ],
});

const emptyTile = (key, icon, es, en, textEs, textEn) => ({ type: "emptyState", key, icon, ...tw(es, en, "title"), ...tw(textEs, textEn) });

// The body of the current tab.
function tabBody(state, tab) {
  if (tab === "list") {
    const mine = favs();
    if (!mine.length) return emptyTile("emptyList", "heart", "Tu lista está vacía", "Your list is empty", "En el carrusel de cada pestaña pulsa «Añadir a Mi lista».", "In any tab's carousel press “Add to My list”.");
    // A ListTile per title (not a titleGrid) so each row can carry its own "quitar" button next to the tap that opens the title.
    // A Row per title: the ListTile opens the title (it takes the room), the button beside it removes it (a ListTile's own
    // `trailing` may only be an icon, a picture or a text, never a button).
    return { type: "Column", key: "favList", gap: 4, children: mine.map((c) => ({
      type: "Row", key: "favRow-" + c[0], crossAxisAlignment: "center", children: [
        { type: "ListTile", key: "fav-" + c[0], flex: 1, title: c[1], subtitle: c[2] || undefined,
          leading: { type: "Image", key: "favImg-" + c[0], url: card(c).poster, width: 48, aspect: "2:3", alt: c[1] },
          onTap: { go: { title: goTitle({ id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3] }) } } },
        iconButton("unfav-" + c[0], "delete", "Quitar de Mi lista", "Remove from My list", { event: "unfav", arg: c[0] }),
      ] })) };
  }
  if (state.error) return failure("tabError", "retry");
  const data = state.data && state.data.tab === tab ? state.data : null;
  if (!data) return tabSkeleton("tabWait");
  const body = [];
  if (data.hero.length) body.push(heroNode(data.hero, state));
  for (const r of data.rails) body.push(rail(r));
  if (!data.rails.length) body.push(emptyTile("emptyTab", "info", "Nada por aquí", "Nothing here", "Esta pestaña no tiene títulos todavía.", "This tab has no titles yet."));
  // "Ver todo": the whole collection in a grid you can sort, filter by decade and keep loading (the `all` route below).
  if (tab !== "mine") body.push({ type: "Row", key: "seeAll", mainAxisAlignment: "end", children: [{ type: "ElevatedButton", key: "seeAllBtn", icon: "arrow_forward", ...tw("Ver todo", "See all", "labelText"), onPressed: { event: "all", arg: tab } }] });
  return { type: "Column", key: "tabBody-" + tab, gap: 16, children: body };
}

// ---- Search: the bar's own field swaps in for the title, results replace the tabs --------------------------------------
// Local `ui` operations run at once, with no round trip: they hide and show nodes by key.
// (at most 8 per action: `browse` wraps the tabs and their body, so one hide covers both)
const searchOpenOps = (tv) => [{ hide: "brand" }, { hide: "searchButton" }, ...(tv ? [{ hide: "tabs" }] : []), { hide: "browse" }, { show: "closeSearch" }, { show: "q" }, { show: "found" }, { focus: "q" }];
const searchCloseOps = (tv) => [{ hide: "closeSearch" }, { hide: "q" }, { clear: "q" }, { hide: "found" }, { show: "brand" }, { show: "searchButton" }, ...(tv ? [{ show: "tabs" }] : []), { show: "browse" }];
// A search submitted: draw skeletons at once, the answer swaps the results in.
const SEARCHING = { ui: [{ show: "searchLoading" }, { hide: "foundBody" }], event: "search" };
const SEARCHED = [{ hide: "searchLoading" }, { show: "foundBody" }];

function foundBody(state) {
  if (state.searchError) return failure("searchError", "search", state.searchQ);
  if (!Array.isArray(state.found)) return { type: "Text", key: "searchHint", color: "muted", padding: 16, ...tw("Escribe un título y pulsa buscar.", "Type a title and press search.") };
  if (!state.found.length) return emptyTile("noResults", "search", "Sin resultados", "No results", "Prueba con otro título o con el nombre original.", "Try another title or the original name.");
  return { type: "titleGrid", key: "foundGrid", columns: GRID, items: state.found.map(card) }; // a tap opens the title page in Kino
}

// ---- The main view: tabs + carousel + rails ----------------------------------------------------------------------------
function mainView(c) {
  const state = c.state || {};
  const tv = c.device === "tv";
  const tabs = screenTabs();
  const tab = tabs.includes(state.tab) ? state.tab : tabs[0];
  const tabBar = { type: "TabBar", key: "tabs", divider: false, value: tab, tabs: tabs.map((t) => ({ value: t, ...tw(TAB_NAMES[t][0], TAB_NAMES[t][1], "label") })),
    // A tap shows the skeleton at once (local ops) and asks for the tab's data.
    onChanged: { ui: [{ show: "tabLoading" }, { hide: "tabContent" }], event: "tab" } };
  const open = { ui: searchOpenOps(tv), event: "searchOpened" };
  const close = { ui: searchCloseOps(tv), event: "searchClosed" };
  // ONE compact bar: `mergeWithKinoBar` fuses it with Kino's own title bar, `dense` trims its height.
  const appBar = {
    type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false,
    leading: iconButton("close", "close", "Cerrar", "Close", { go: { close: true } }), // the person's way out is always the leading
    title: { type: "Row", key: "titleRow", gap: tv ? 24 : 8, crossAxisAlignment: "center", children: [
      { ...iconButton("closeSearch", "arrow_back", "Cerrar búsqueda", "Close search", close), hidden: true },
      { type: "Text", key: "brand", style: "h4", maxLines: 1, text: "Internet Archive" },
      ...(tv ? [tabBar] : []), // on a TV the tabs live in the bar: one row for the D-pad
      { type: "TextField", key: "q", hidden: true, flex: 1, kind: "search", maxLength: 200, ...tw("Buscar en Internet Archive", "Search Internet Archive", "hintText"),
        onSubmitted: SEARCHING, trailingIcon: "search", ...tw("Buscar", "Search", "trailingLabel"), onTrailingTap: SEARCHING },
    ] },
    actions: [
      iconButton("searchButton", "search", "Buscar", "Search", open),
      iconButton("settingsButton", "settings", "Ajustes", "Settings", "openSettings"),
    ],
  };
  return {
    type: "Scaffold",
    ...(state.searching ? { onBack: close } : {}), // Back closes the search first, then the screen
    appBar,
    body: { type: "Column", key: "page", children: [
      { type: "Column", key: "browse", flex: 1, children: [
        ...(tv ? [] : [{ type: "Column", key: "tabsRow", padding: { compact: 0, expanded: 24 }, children: [tabBar] }]),
        // The tab's body: ONE scroll with a fixed key (the root `padding` goes on the scroll itself: fewer levels, and a tree
        // may be at most 10 deep).
        { type: "SingleChildScrollView", key: "tabContent", flex: 1, padding: PAD, children: [tabBody(state, tab)] },
        { type: "Column", key: "tabLoading", hidden: true, flex: 1, padding: PAD, children: [tabSkeleton("tabSkel")] },
      ] },
      // Search results: hidden until the search opens.
      { type: "SingleChildScrollView", key: "found", hidden: true, flex: 1, padding: PAD, children: [
        gridSkeleton("searchLoading", true),
        { type: "Column", key: "foundBody", children: [foundBody(state)] },
      ] },
    ] },
  };
}

// ---- Route "all": a grid of the whole collection with filters and "load more" -------------------------------------------
const SORTS = { downloads: "downloads desc", recent: NEWEST, title: "titleSorter asc" };
const GRID_PAGE = 30;
const GRID_MAX = 150; // titles live in the state (64 KB): stop here
async function gridPage(tab, sort, decade, page) {
  const row = ROWS.find((r) => r.id === tab);
  const query = row.query + (decade !== "all" ? " AND year:[" + decade + " TO " + (Number(decade) + 9) + "]" : "");
  const found = await docs(query, GRID_PAGE, page, SORTS[sort]);
  return { items: found.map((d) => compact(toItem(d, row.kind))), more: found.length === GRID_PAGE };
}

function allView(c) {
  const g = (c.state || {}).grid;
  const row = ROWS.find((r) => r.id === (c.route.params || {}).tab) || ROWS[0];
  const names = TAB_NAMES[row.id];
  const chip = (key, options, value) => ({ type: "Chips", key, value, options, onChanged: { ui: [{ show: "gridLoading" }, { hide: "gridBody" }], event: "filter", arg: key } });
  const back = iconButton("back", "arrow_back", "Volver", "Back", "back");
  return {
    type: "Scaffold",
    appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: back, ...tw(names[0], names[1], "title") },
    body: { type: "SingleChildScrollView", key: "all-" + row.id, padding: PAD, gap: 12, children: [
      chip("sort", [{ value: "downloads", ...tw("Más vistos", "Most watched", "label") }, { value: "recent", ...tw("Recientes", "Recent", "label") }, { value: "title", ...tw("Título", "Title", "label") }], g ? g.sort : "downloads"),
      chip("decade", [{ value: "all", ...tw("Todas", "All", "label") }, ...[1930, 1940, 1950, 1960].map((d) => ({ value: String(d), ...tw(d + "s", d + "s", "label") }))], g ? g.decade : "all"),
      gridSkeleton("gridLoading", true),
      { type: "Column", key: "gridBody", children: [
        !g ? gridSkeleton("gridWait") : g.error ? failure("gridError", "filter", "retry") :
          g.items.length ? { type: "titleGrid", key: "grid", columns: GRID, items: g.items.map(card), onEndReached: { event: "more" }, done: !g.more } :
            emptyTile("gridEmpty", "search", "Nada con ese filtro", "Nothing with that filter", "Prueba otra década.", "Try another decade."),
      ] },
    ] },
  };
}

// ---- Route "settings": Kino's own settings form for this plugin, inside the screen --------------------------------------
function settingsView() {
  return {
    type: "Scaffold",
    appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: iconButton("back", "arrow_back", "Volver", "Back", "back"), ...tw("Ajustes", "Settings", "title") },
    body: { type: "SingleChildScrollView", key: "settings-page", padding: PAD, gap: 12, children: [
      { type: "Text", key: "settingsHint", color: "muted", ...tw("Agrega colecciones o búsquedas de archive.org: aparecen en la pestaña «Mis direcciones».", "Add archive.org collections or searches: they show in the “My addresses” tab.") },
      { type: "settings", key: "form" },
    ] },
  };
}

export async function screen(c) {
  const ctx = c && typeof c === "object" ? c : {};
  const name = ctx.route && ctx.route.name;
  if (name === "settings") return settingsView();
  if (name === "all") return allView(ctx);
  return mainView(ctx);
}

// ---- Events --------------------------------------------------------------------------------------------------------------
const compactFound = (items) => items.slice(0, 60).map((c) => compact(c));

export async function screenEvent(ev) {
  const e = ev && typeof ev === "object" ? ev : {};
  const state = e.state || {};
  const tabs = screenTabs();
  switch (e.name) {
    case "open": // the reserved first call: load what the first tab shows
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
    case "tab":
      return tabs.includes(e.value) ? tabPatch(e.value) : null;
    case "retry":
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0], true);
    case "slide": // the carousel settled on another page
      return { state: { slide: Number(e.value) || 0 } };
    case "fav":
    case "unfav": {
      const list = favs();
      const has = list.some((f) => f[0] === e.arg);
      const hero = state.data && Array.isArray(state.data.hero) ? state.data.hero : [];
      const item = hero.find((c) => c[0] === e.arg);
      if (e.name === "unfav" || has) saveFavs(list.filter((f) => f[0] !== e.arg));
      else if (item) saveFavs([item.slice(0, 5), ...list]);
      // Any state change re-draws the screen, which reads the list from storage again.
      return { state: { favs: (Number(state.favs) || 0) + 1 }, toast: has || e.name === "unfav" ? { text: "Quitado de Mi lista", textEn: "Removed from My list" } : { text: "Añadido a Mi lista", textEn: "Added to My list" } };
    }
    case "searchOpened":
      return { state: { searching: true } };
    case "searchClosed":
      return { state: { searching: false, found: null, searchQ: null, searchError: false } };
    case "search": {
      const text = String(e.arg || e.value || (state.inputs && state.inputs.q) || "").trim();
      if (!text) return { toast: { text: "Escribe qué buscar", textEn: "Type what to look for" }, ui: SEARCHED };
      try {
        // The very same search Kino's own search uses (`search` above), so both always agree.
        const found = await search({ q: text });
        return { state: { found: compactFound(found), searchQ: text, searchError: false }, ui: SEARCHED };
      } catch (err) {
        log("screen search failed", err.message);
        return { state: { found: null, searchQ: text, searchError: true }, ui: SEARCHED };
      }
    }
    case "all": {
      const tab = ROWS.some((r) => r.id === e.arg) ? e.arg : ROWS[0].id;
      let grid;
      try {
        const first = await gridPage(tab, "downloads", "all", 1);
        grid = { tab, sort: "downloads", decade: "all", items: first.items, page: 1, more: first.more };
      } catch (err) {
        return { toast: { text: "No pudimos cargar la lista", textEn: "We could not load the list", role: "error" } };
      }
      return { state: { grid }, route: { push: "all", params: { tab } } };
    }
    case "filter": {
      const g = state.grid || {};
      // `arg` is the chip that changed (its new value is `value`); "retry" repeats the current filter.
      const next = { tab: (e.route && e.route.params && e.route.params.tab) || g.tab || ROWS[0].id, sort: g.sort || "downloads", decade: g.decade || "all" };
      if (e.arg === "sort" || e.arg === "decade") next[e.arg] = String(e.value);
      try {
        const first = await gridPage(next.tab, next.sort, next.decade, 1);
        return { state: { grid: { ...next, items: first.items, page: 1, more: first.more } }, ui: [{ hide: "gridLoading" }, { show: "gridBody" }] };
      } catch (err) {
        log("grid failed", err.message);
        return { state: { grid: { ...next, items: [], page: 1, more: false, error: true } }, ui: [{ hide: "gridLoading" }, { show: "gridBody" }] };
      }
    }
    case "more": {
      const g = state.grid;
      if (!g || !g.more || g.items.length >= GRID_MAX) return { state: { grid: { ...g, more: false } } };
      try {
        const next = await gridPage(g.tab, g.sort, g.decade, g.page + 1);
        const items = g.items.concat(next.items.filter((c) => !g.items.some((x) => x[0] === c[0])));
        return { state: { grid: { ...g, items, page: g.page + 1, more: next.more && items.length < GRID_MAX } } };
      } catch (err) {
        log("more failed", err.message);
        return { state: { grid: { ...g, more: false } } };
      }
    }
    case "openSettings":
      return { route: { push: "settings" } };
    case "back":
      return { route: { pop: true } };
    default:
      return null;
  }
}

// ---- Home-screen widget (apiVersion 35): a few titles for Kino's widget on the phone -------------------------------------
export async function widget() {
  const found = await docs(FILMS, 6);
  return {
    title: "Internet Archive",
    items: found.map((d) => {
      const t = toItem(d, "movie");
      return { title: t.title.slice(0, 60), ...(t.year ? { subtitle: t.year.slice(0, 60) } : {}), image: t.poster, ref: t.ref, kind: "movie" };
    }),
  };
}
