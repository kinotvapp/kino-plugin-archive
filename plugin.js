// Kino plugin: Internet Archive (archive.org) — public-domain films and cartoons.
// Declared hosts: archive.org and *.archive.org (downloads redirect to a storage node such as
// dn720705.ca.archive.org).

const BASE = "https://archive.org";
const FIELDS = ["identifier", "title", "year", "description", "subject"];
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
// Public domain by AGE, never by what an uploader says: archive.org's collections are open to anyone, `licenseurl` is the uploader's
// word (a 1995 series was marked public domain) and many works of 1931-1963 had their copyright renewed. In the US a work is free on
// January 1st, 96 years after its release: up to 1930 during 2026, up to 1931 from 2027 on. An upload under another license is out.
// From 1912: older uploads mix in erotic shorts and other footage no store accepts; the good ones are in CHECKED.
const FREE_BY_AGE = "year:[1912 TO " + (new Date().getFullYear() - 96) + "]";
// Checked one by one (2026-12-26). The first line is before 1912. The rest are on Wikipedia's "List of films in the public domain in
// the United States" as "Copyright not renewed", and archive.org marks these very uploads public domain. Add one only the same way.
const CHECKED = [
  "le-voyage-dans-la-lune-1902-georges-melies", "The_Impossible_Voyage", "TheGreatTrainRobbery1903_201307", "Frankenstein_1910",
  "his_girl_friday", "doa_1949", "Detour", "TheStranger_0", "suddenly", "angel_and_the_badman", "meet_john_doe", "NothingSacred", "AStarIsBorn",
  "penny_serenade", "royal_wedding", "The_Little_Shop_of_Horrors.mpeg", "gullivers_travels1939", "BeatTheDevil1953", "kansascityconfidencial",
  "Martha_Ivers", "fathers-little-dividend-1951_202402",
];
const PUBLIC_DOMAIN = "((" + FREE_BY_AGE + " AND licenseurl:(*publicdomain*)) OR (" + FREE_BY_AGE + " AND -licenseurl:[* TO *]) OR identifier:(" + CHECKED.map((id) => '"' + id + '"').join(" OR ") + "))";
const NOT_ADULT = 'NOT subject:(sex OR sexy OR erotic OR erotica OR nudity OR nudist OR nude OR adult OR porn OR exploitation OR xxx) AND NOT title:(sex OR sexy OR erotic OR nude OR nudist OR porn OR xxx) AND NOT creator:("Johann Schwarzer")';
// Free by age but left out: characters that are still trademarks, racist titles, and compilations that mix both in.
const LEFT_OUT = 'NOT title:(mickey OR disney OR sigmaboat OR "steamboat willie" OR "plane crazy" OR "barn dance" OR "gallopin gaucho" OR sprague OR bosko OR "congo jazz" OR "hold anything" OR "sinkin in the bathtub" OR "box car blues" OR "booze hangs high" OR cannibals OR "birth of a nation" OR "uncle tom" OR "africa speaks" OR ingagi OR haxan) AND NOT identifier:(*publicdomainanimation)';
// All of this applies to the plugin's own lists, not to the addresses the person adds.
const CURATED = " AND " + MOVIES + " AND " + PUBLIC_DOMAIN + " AND " + NOT_ADULT + " AND " + LEFT_OUT;
const FILMS = "collection:(feature_films)" + CURATED;
const CARTOONS = "collection:(animationandcartoons)" + CURATED;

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
// most two of Kino's other titles. Each form is one request, all sent at once, so a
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
  // Every form at once. A form archive.org fails on is left out; only when every one fails does the search fail.
  const answers = await Promise.allSettled(forms.map((form) => docs(titleQuery(form) + " AND " + FILMS, 25)));
  if (answers.every((a) => a.status === "rejected")) throw answers[0].reason;
  const found = [];
  for (const a of answers) {
    if (a.status === "rejected") {
      log("search failed for one title", a.reason.message);
      continue;
    }
    for (const d of a.value) {
      if (seen.has(d.identifier)) continue; // found by several forms: listed once
      seen.add(d.identifier);
      found.push(toItem(d, "movie"));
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
//
// The look: an IMMERSIVE screen (no bar: the carousel runs edge to edge under the status bar) with controls that FLOAT over
// it in a `Stack`: a round pill (name + chevron) that opens the sections menu, and a round search button. Kino draws its own
// Close at the top end, so the screen draws none. A Kino that cannot do that (no "immersive" in `caps`) gets an ordinary bar.
// =====================================================================================================================

// ---- Pictures held in the code (`data:` URLs: no file to ship, no network) -----------------------------------------------
// Made by test/make-art.mjs with the plugin's own colours (theme in kino-plugin.json): SCRIM (1600 x 64, wider than any box so `cover` scales it by height and shows the whole gradient) darkens the foot of the carousel so
// the text reads on any picture; NUMBERS are the outlined 1 to 10 of the Top 10 row ([url, "width:height"]).
const SCRIM = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAABkAAAABACAYAAABC3LudAAAC0UlEQVR42u3ZLy8nAACH8R/GnPk3m9lsNpvNJtgEwSYIgiAognBFERRFuXLlyhVFUiRFkhRJkiRJuyRpknbs+za++4TPG3jqM5iZ+jEAAAAAAABoIgIAAAAAAFA5QIYAAAAAAACaZIAMAwAAAAAANMkAGQEAAAAAAGiSATIKAAAAAADQJANkDAAAAAAAoEkGyDgAAAAAAECTDJAJAAAAAACAJhkgkwAAAAAAAE0yQKYBAAAAAACaZIDMAgAAAAAANMkAmQMAAAAAAGiSATIPAAAAAADQJANkAQAAAAAAoEkGyCIAAAAAAECTDJAlAAAAAACAJhkgywAAAAAAAE0yQFYAAAAAAACaZICsAgAAAAAANMkAWQMAAAAAAGiSAbIOAAAAAADQJANkAwAAAAAAoEkGyCYAAAAAAECTDJAtAAAAAACAJhkg2wAAAAAAAE0yQHYAAAAAAACaZIDsAgAAAAAANMkA2QMAAAAAAGiSAbIPAAAAAADQJAPkAAAAAAAAoEkGyCEAAAAAAECTDJAjAAAAAACAJhkgPwEAAAAAAJpkgBwDAAAAAAA0yQA5AQAAAAAAaJIBcgoAAAAAANAkA+QMAAAAAACgSQbIOQAAAAAAQJMMkF8AAAAAAABNMkB+AwAAAAAANMkA+QMAAAAAANAkA+QvAAAAAABAkwyQCwAAAAAAgCYZIJcAAAAAAABNMkCuAAAAAAAAmmSAXAMAAAAAADTJALkBAAAAAABokgFyCwAAAAAA0CQD5A4AAAAAAKBJBsg9AAAAAABAkwyQBwAAAAAAgCYZII8AAAAAAABNMkCeAAAAAAAAmmSAPAMAAAAAADTJAHkBAAAAAABokgHyCgAAAAAA0CQD5B8AAAAAAECTDJA3AAAAAACAJhkg7wAAAAAAAE0yQD4AAAAAAACaZIB8AgAAAAAANMkA+Q8AAAAAANAkA+QLAAAAAACgyTeda8VLIrBrxQAAAABJRU5ErkJggg==";
const NUMBERS = [
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAACrUlEQVR42u3dP04jMRQHYFqKFVR0VEgUoVlxAG4RcQxaSsqcgWrrvUOOQb83YeUiUmQ8Gc9fe2a+4tcFiL5xnt8Mjt7Vza/rK5kvEIADrz7Pj7dP76/3H3GAj5z9y93+35/f320JrwM+cEXnQJ/neNh9AZ8J+zzAB5aQ42H3/fx4GyB/ZP9yVx36YrDDJhjDvb/eJ6HjhIsS/dwH8Av5fHv4m9gIs7BPqWWVV4+dKglNJaQLeqlVvrjNsS92qrQAb8HuC31KqPnAMzqRz7eHwdipsrJ58CGdCPACnQjwAp0I8Jk7EeAzdyLAM7HH7ESAz9yJAL+APUUnAnzmTmTz4LVgrx68VCeySfAUdnhaVxJ7teClO5FNgdeMvTrwmjbH1YOnnvbVhr0a8NQGORXY0PK0CvC5sMPzlqG/f/Hg8eqe6lZ9rAu6ePC4KxkbOuwDY36CFg8+5SPWFDbwifrtJmzgE4DH50eAT1hSUtjxWRWb5gQYZzdPT/GF1RaO0BZewgY+4o3PhU6k8W+4te95a5/CbvouDvCBR9VOt+m5Z7aBZz6ezU3bAXngHf4B0ZbzzRF4z5oeanEbdChDfT49wFsO2Mdfyc5Z0cArOtIMHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOHDhw4MCBAwcOvBx4PMkQeCZ437mdx8MOeG7i0WNDy0nbZKzNg8cD9rqu8rZphsATiadf5aLHpaTU6l4c+E1iwF7ADGMiU9Bh2mHOrE7gHUpL15R+/4sD74veNBgVeIfE08CbEl5Xy3teNPj5io8nGpbcGFcPvqRAAL7u/AeoHltj6eFJvwAAAABJRU5ErkJggg==", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAAEbElEQVR42u2dPW4dMQyE3bow7CqdKwMunCbwAXILw8dw6zKlz+Aqde6QY6TPTV6g4gEvxO77Wc1QQ4oFy8TeL8xoKFLS1e3N9VWFXxSEAl7AJeL99f7HWrx8//JSwAGA//78ttsS7c8W8DOiZepWyGuhlv1pQatmvTTo3x9PLUN3tzfXZ8Xz493u8+3hKPjnx7uvUwL/fHv4tQa5gTsX8lq0f6j2d638jD/TAG8ZxgS9lPVr4EdkuwRsBuiljFeAPtTmtcxjg7axpPGeTmZYZr+/3rvD3kf72aNczBDYHhKyRWI85GVK2IcLqjd0KvAFrZSBfQx6SODWZ4/U7Es1nenTXaSkOQNV2PuwXp3lXFykRB32PjykhS4lSovkpXrevkUeeDQpOSUt0sBtdrMWuMNgSwt6AQ2R3cc2oBjSZct/SeCs7D61v83am2FpuXR2b+3uKGc5pXPDgr3kjde6RmjHgvLlEOBtYUF+7JKMXOr9Ef/LDtcN1OIJl5Ne59Czt4Heu7E7ihLA0XLSW+2hpQUtK1JyYjNqy1Ypeh8H7Vak5ARVcCCTwO4kSgHvKT4Q2b2W5T1abteUocDthyk5gsMs7y2IkDoO7cQrLU7IxRzZbIaV8z1ZxLBfSLmTAY5aMNELk/LvJ/FBh/qN3ChCbailA84ayEGtMUinkk4jPRZOCeAKHxPhdyzgBbyAn/UxW8tndOk8DfCtu3LMhi2rEg5d2jMHb1DAZXy4zfJLy3tmdqcsfHqmZO1HMMbK0pX2a22tY4XQUs+SNTiJKsyQWw+0idlLgnHqIOX27KnW1plDO/SRaWQDojc5hp2bZx7VS9ti23LHicfRvNRNZLWw2Y2cJJAYk1CL9INASmFrgpSjbqq3CSFmxRknIUpKHOUkDXDG8RPpgXyl299QB63kj5woWED14ybhgbNOPDN3McPCttUk6qYK9h59CguIOjUX8uh3VN0Oe7lBRAu4JCWhru+IZgFtCc+QknDAWVKS5gqmiBYw/CVjLAuI0m3bXPBokJQFdJKSEMCjW8BwwFkW0OsGt1DAWfceelrAMMCtlKBu+hml2/LAs1jAEMAzWUB54KzS3UrJVG9AzGQBpYF7WcBpn5VhDvB4Dv2HA57ZAkoCz2wB5YB7dW+UXh8sCzgD8FksoAzwWSygBHAvC6j6amx1bzIDn80CDgUefYAnFHCvAR41CzgE+MwWcAjw0m1H4KwZ7igW0BV4WUBH4KXbzsAzDvDIAs8wwx0G+Gzdm+HAywI6As8+wCMF3Op2WUAi8LKAA2/mZFpA72guiHFPV4gZboVoaxRisQ5hAZVi2M2cLN22rkQ1XIGzLKBqLEnc1mZH9y4g66lzxUDcLiojJVGhU4Hb7M4uJYzHqTdrN/IN+WjR8xTlkBvno0fPBcAFvIAX8AI+Cngtms6LZtlCZ1tYhY9z4bP2qEaV9s6bV8gxttq8IjyUlCEkOj4zxPCnwVrnZ8sLVdFieIvt2ENJGTJfsolcUcALeMX/8Q8LecNLwqm6awAAAABJRU5ErkJggg==", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAAEsUlEQVR42u2dO24cMQyG3bownMqdKwMukibIAXyLhY/h1qXLnMFV6twhx0ifmzhgYWAhUDOzEn+Kr4LtPr7hUHzr6vbm+qpETwpCAS/gJQW8gEPl9fn+rSc/Hr98K+ATQgDfXx5+//v1/eNS+fPz69/T092pgB+QUcje4IcDzYkls7Psi0n7tiC9vzwQqI/bm+tD8vp8T1q9qfEpgZO2SUHegt/7Djpo0wDvwSbQs5A5OT3dmYO+3IRIaPSe0APlvjsscNIoRsvgoM+FHqwF6Etg06uuCftcVkNXNyMaJmRPOG/GPXDugLQAu+fJaB2ksA+2DLtnXjQiU8iHUpCx8oCcgY6OSuF2G+Vjo7wXdEQKNyWWYffsOdK0QLXbot0+alpcAG9eTTewOdOC0nJYmlVau+nz6NX/FETw1PrnpoGjDspeAgrxXRpaDglykGH4RpFBXMsRHgskX4JKNO2JhL/fvlEpgB8tk3HlOQlNR4b85oC3BxdB1c7ZtPnzsMBHo74W+qxL2v6OsIfmTPDRPvRZLUd5K2bcwvawGvmTkmmFS8yau8BHKoHUphYk8yvmQ/uj0DkXcCZFKhUUodxDeJVn609zUeSsG9a+aVJmxWx6lisaXxC4vElnLMMDP9LGhm7OkfJWEL9veaMmHZDSZS2pcN8d8HONbxvpkVWV9MC1pYAX8AJewAt4DOCp3EILoywpAh9LQ1oFXNGchE9eRTInLtKzlrQ7fAHCwjx+qhLb6vn8VEXklRslEHNE5tskkJrbTlNotLyZbwSysvQgTasb2tuoZk6gcCZEa5DWTbsysha6cmA2/AqmlbDdjZx4H8hyOVRlJcuXZmzQQpUm3WCsN+DuR789Aed6G9PsLVyl4dxCsgKu7H8jd6cUcGVbXm6hsi9egc+Gi4gwLRXaK+dTKnm1Y1qkA6FKzx4osUkeoGEKENIPJl2bxOhecSmXMmUj0EgRWRI6IoPovk2CHgo3HyoBHeGxhOm8QqzxQFTwQ/UWctCt9aiEa1duoc+aFum2iZAjJ+1Ba8lbCQm89eVn/fMCrqzlku5hWOCo4arZqDMscMmihqQdTwN8ZsCqgCuv9yvgysAlI87QwCWXEBfwATtewAt4mRTXwLldV5q3t6Y4NI9WaSTrhGndwpElkUiNDx34rN7ImSq0v/TOTO4GV2lND5u8Gi1rcVuVKz0L/mMtdMmDNGwBYvaPIdrKwpbYpNwuyebJ0EXkc02aWQojdV1u+DYJSU2adRVTNAJJt5aNQk/T6iZlUvbuYOu5Yr00QthmTuk72GYuvkvTroxqiG9f52rIB/i8nLYfAS8912l65KQ9sFDXqpP2nl/RixyeNT9Uhb4PucYGd2y5txu/XQ7Gth7Linn5dKPfqF2CtdxAMbyu9R0LEki1oGag5FawwX0pqCvQUcGNxoIxeCOQhUUFRw5ILdgqrW6ceVnlMvYSY5rdYEtazlZoey8no93vuHRK+DMqRdp2zlajXT9T3bO9vkMCL6Xx9AB7oNG7ZU22K/e0fcbO08PagqzVQGq6P3zksuoRsQDaVEM+gR9ZRLOqSTTUBMQsfIuQ3Y2c9LYBaU9U1IIah1IQCnhs+Q/RT2gEDGvNlwAAAABJRU5ErkJggg==", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAADbElEQVR42u3dPU4kMRCG4UkJEERkREgTQII4ALcYcQzSCQk5AxExd+AY5NwE5KClwXI37Z8qu6veoJLVLsGD15+nutqzuzg/21F6BQLggG++Do9Xh+PT9ctphT8DvHG9Pd98fL/f/yzV5+vt18P+8g7wyhX9H3RcYdUDXlABLhdbE90UdtgaYsS355ufi/OzZB2frtXRTYHHeA/7y1nsqcLfSfy7O8AzA3IN9hx6CFLAM7aSpW1krg6PV3/QAV+osCIjrKLS2MvNHQHDSm0BHrYowFcEZSl26tQCeMOgBLxydX++3lZhA64UlIAXHAMDFOAbCUrAFY+BgHcISsAVj4GAC/dLAB8gKAFXDkrAO61uwJWCEnDloARcuF8CuHK/BPDOQQl4YphHMigBF+6XAN7xGOgeXPsY6B68R1C6BdfqlwA+yOp2Bd4zKN2B9w5Kd+Da/RLX4BJBWbMdmQeXCMqaT6amwSX6JWH/r/nFmQZv3S85fW0EcIWgbPHzTIJLHAMT7+cALhmUrX6mOXCJY+AUlIArByXgCv2S8EsDvFNQAq54DARcOChjmHi7cg0ufQwM/3viNoFbcI2gTPVl3IJLHwOn9+EBVwrKuc6jO3CJQcz4GHh6DZ57cI2gXOqtuwLX6JfEd1K5BtcKSsAVj4GAK/VL5u6LdQmueQx0D94jKF2Dax8DXYP3CkqX4HFQShwD11zY6Aa8Z1C6A9ful7gH7x2UrsAlBzFL7vA2D641X1JarcBTj/JC1VzoPvR8yUjgqSq5gXno+ZLRwUu2v+5BmZoNrKmaRVDzy1+LvqkXV0eq1EJZg76pF1dHq1TYNwEf5cXVESv3w1r26u754uqoldNsywZndf+/tVSBt/oUZ73WbiuAC4AvtZQBB9z5lkJoKocmx8IOx0I++Ch/8Cn9clA+2leA5379Lc2rBu3Zmi941ioz7dmllT5amXkAsRSkHsHFH7HNPZiYHq5aBu/2EHkL941zmwTggAMOOOCAAw444IADDjjggAMOOOCAAw444IADDjjggANuEbz2ibwb8HhWRnrG2z14iwnfxFfT7AAXmvCNhzJzrg5xC1464ZuagK0Z9HEFnjvhm5q0ktq7TYLXTvhKY5sET13EMAq2WfCcCd8QkJJ7tivw1ITvVGtvjAN84wUC4LbrF2xQHOD2/AcmAAAAAElFTkSuQmCC", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAAED0lEQVR42u2dP04dQQzGaSkiqOioIlFAgzgAt3jiGGkpKTlDqtTcgWPQ5yaJXKy0mcy83R3b4z/zFS5ASOz+np/H4/nsubj6dnkBG2eAAOAAzrbT883p9eX2jez3r8c/nu3nj+8fy7OGA04P7x3wHiOHcQ2cHjAD6LV9vt9/uQQeIWxwzBXwp7vrh0pMpIcMaafnG3HoosDLB3u6uw4Le22f7/f/vBdnQVVbILPAXkzKy1W8O3IY2Qu918tVYndG2LXQYga8zEyyAn99uQVwy7AC4ACOkKICfJ0S0sKCRVMZeJEuTRFOTNPCGYC72vhkB+5ua58VuNvilRRwKgmgPDsQOA4gANznEVsm4CEOkTWAa71wCpkEgAP4PMApdwXwgcAtS58ADuAADuAADuAADuAADuAADuAADuAAbirkBPCBqisJVROAAziAAziA+wJOi/JyqNsy+hsAZwLvNe8fQDrgpXjHG/zUwD2Cdwmc1Kr085FeTzq83qNNlFRRhQZOcCWbaVvKV+ssKH1/zznwFmFmmv4e+va0sppQwKOJ8VuLM4AbePuIEDN1u4mFp0/f31MLMQCeCDqAN1oDpXp6APxATNdIGQF8A7p05oLRSxvQpUMLRnfsWERdtQ2WMglOy8lWTYRArC3CMAN1IZCkl29V/NY1HOmxfeVulGpGboDXJnJyXrS35166eFY+h6vZs7VJylvhZQkTZQ7MNUlvl/Zy1VGoI47HWsOFpWK8tJe7na581Jtq/1cKumTGolIvII8kzzzixQSM+zK1tUQCusRwsWFXEqyvI1hM8yC3Bp0b08uMhbP7TCknk8yapBfPtLeJlNcicDdkUtrH1Fe4SHp5GVYAfEDZQSJbSX9RUZktWcfx9MBLL+dkLG6G/UaK5Zy8vCymAfjOOk/4+eHRUkQAHxxWOHGce8g8JXDLyXMADuAAnm4DxJFzcHNxeDjjBKhHswLgCCkADuAAjo3PlFv7nrNNFK9QS0F5FgcQgiosHLFFvPzu3GLVUmDR77UnO0xziFwT4myoXR+0Y3damUSvmFO6Y2wKIdBe6XBLEy4FfQqpW+0lt7yqNmSAC11DzFmmgy7EnL0vKQm950MPKVfmxkuJcRpTCfIlct0WdLScKLd/SzRYpW+qku7R3Nufqd2vWXq3xH7BJXA0xhoB32r9loYcsvU7wwiP8pvl7k5kyYqcx5kp7m45ka5bYECN4k4TI5gc1TAsh4xJZSXDq4URoIcaoxcderhBkZGhhxyFalG9m3rYb88JkKW3hx9nfTRHt/L2Vl0m3MD23t3oqOGS5wpgFhdwmIoqNSt+50BbXjPjQg1V83pcK6MgFqqN3sPFScahBleDKXs9dwxf+svvRn0IuN4RBuAADvvP/gItrb22ymjPywAAAABJRU5ErkJggg==", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAAERElEQVR42u2dPU4kMRCFSQnQEpERIRFAgjgAtxhxDFLCDTkDEfHcgWOQ700WOUBClnu6237153pBJStWM3w8l6vKrvLZn4vzM5qeEQKBE/iU9nh7ef/6fP33tx2erg4EDrb3l5vjv4+H/6fs8+3uq/xBCHxQ0WugayuqJ3AhVZ8yAh9U9fvLTYHYtMPTVevnjwTeqerH28tF2L+t8f/uCRyk6q3QCRys6jX3glA5Vb1D5YiohapesfJHQ7oVqnrFXp+vCVxa1QSurGq6FGVVp940LVSdNiy0UnW6xGdJ1Z9vdyqgU6X2xU+2YJflrQE6VfHKWtXls9KUZ1v+2lLVUx9AtHy2taqnPmKzgF0inYVw8yj5u5rDLifl2m6kzh6lVe0KuKa6rVTtBrimui1V7QZ4uf8hrW4PqnYBvI5MJNTtRdUugEuq25uqzYFLqtujqs2BS6jbs6pNgUuo27uqTYGj1d1Kzb2p2gw4Wt0tN+JR1WbApdXNDghFdWt0L4QCTnUrAqe6lYFT3YrApdXtOQQ0AU51KwKXyCo1DnrDAkereymFr3sstZpcXQHXUPcWS1O8slB3BPBhT3Na0Uu5PL90z8RLzB72rHJ0VViBn0LdveCLMMID96LulsvRvtYmDtyjurcexWlBT6HuLd1p4a661erW6MGJCF3sfrd32FbQRS5lRlD3GnTXwKOq2wJ6enWfgu6y5WQGdWvW26nulaokOhuF9lTOALvlWpBRSzh1/1QFi0m2gEttoDDgkmn8Uh+l5OfXn4naQGHArUBLgpfYQGGpvEZcvGOEqUihC3Fq5HLDbMFeGsBb/q0umiGhu5kIJAW8t7bRah9HQUeeFEFKsaiJD6OFJCnoSLcC2TAllNQb/0oMSkBOdnMDvI4IRpKNGjpiBaK+GwT4aAJSRwOImLfeY0a/I8qtuIjBpbI6pGtBuRXzGLxObpD3RZDDE+pV2OtWzENC6XIo0pcj3J550Uq64I8UByIJMo1Q6mWqMQRnZPNE+HHTKiE6bZZekfV+YwLcszuRcCsEbvidVYAjQ0LN5iiJ79wTGoZenhYb5+iqNAOuFaGgI6uwwNFvK0wLHBViRQU+GsoSuHfgdCn04QTuPUoJFRYy8VFOfDylySlSexavWJ7NVZ7lAQSP2OY7YuMhsvIhch0ajixTXpMwuOrGi0DK7YK86mbQAcHLnAY3aHldWbkLmRfyd0YBbDkJ2vrNpqodbgXVHcy2QaVsjo2xHTGvdBt22tZvi3cxUw83OBUloPwox3dMMrcw5IAazQ2UI5g2bqCRXEuIIWNbNtAI0EON0YsOPdygSO3aBkehBoUeethvNOjhx1nvhY4sdKUd2N4DvcS9GuCnfJKgJxvVGDQ59aMbPSdFUuBTPCuDAv/jbrZWBVM/nDR6aiRhUz8N5gl8msfvRl1NKRwtbbB83lHJCsiW8QFTGoETeFL7BpEYCNs1IdnpAAAAAElFTkSuQmCC", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAADTElEQVR42u2cMU4jQRBFSQkQRGRESBssCeIA3MLiGKSEhHsGoo25A8cg5yagDpCsEsYeT8/0f78qqBChfm6/cff/9sn52elJzXpTEAp4Ad87d38ubp4erp7bvP37+/7x//bTYdpavtfV1jgc+Ob+cuMC99Bpa14deHu1s4GOc+yOL9grQ58M/AfPtX/8eX52aj1tjW2tcf2LAo8PxKeHK3vQcdqa44N1EeBRJRlh74I+RS0HA395vH4Nb6XUs82isekOvHb377t8UeDZYf+0ywt4AS/gBZwCvB6aKzw062Ph7t095fBTB58OwKfcINbRfkWd1OXVkbN9ibXYXYrT9ezm/nKITtIGEHNgtxdrtetZl4htlE5ShshzH/Rz8037WkLU30idpADe88AWI7YCvudj7MvjdTedNH0W8D06mXNeaH87d3fbA2+7sJdO2rujgMN0kgq4gk6sgSvqxBq4ok7SAO+pk7m15dLJijqxBR7v60c0rNIC73n33eNbEHaw45XxqCgtDfDt62E1nVgCV9aJHXB1ndgBX0onx0RpKYArRWn2wAk6sQIew+uRyXwK4ASd2ABXS+btgS+VzPfWiQ1wik4sgJN0YgFcrehjD1w1SrMErlj0sQauHKVZAqfpxAo4QSdo4ESdoIETdWIDXKnoYwmcqhMscOWijz1wxWTeCjglSrMBrl70sQNO1gkOOF0nOOCEoo8VcFKUhgfuoBMUcErRxwa4g04wwGnJPB44qehjAdxFJwjgTjpBAKcVffDAqVEaEjix6IMGTo7SkMDddIIC7qATaeCOOpEG7qgTDHBS0QcJ3FUnssDJRR88cGIyjwLuEqVhgNOLPjjgzjqRA+6uEzngDkUfFHCnKE0eeAadSAF3KfpggGfQiQxwt2ReHrhT0QcBPItOJIBn0okEcLeijzxw1yhNErhj0UcauHOUJgk8m06kgGfQyVDgGXUyFHhGncgAdyr6SALPqpNhwJ2LPvLAe15WqetEArhrlGYJnKYTvFJoOkE/NIk6QX8sJOpE5uAzFXrc3RSdSN2lHKqWCFsxKEbcFu5rzLYjfIzQSO6WjNimDkklUjWJWHNzhS1d5tw1il0Ti68NxqHuaPQPRRbwmgKuPl933YG+ba/o8AAAAABJRU5ErkJggg==", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAAEe0lEQVR42u2dPW4cMQyF3bow7MpdKgMukibwAXyLRY7hNmXKnMFVat8hx0ifm2xAIAMsBEkrjR4pUvMKVsnOyh84FP/35v7u9oZiJ4RA4AROIXACV5eX54cv3799+pET+TcCH5TT6+Pp98/Pf/7++nruEfmMfJbAG7X4/e3poxdySeRZ3rTfzUH2aHOP1hP4fxEbXAF1Pr0+nu/vbptE/q98pvQ8+a7DApdXvQKmGXJJ5Bml5880M65gI0C3gp8FfYr3kTMdL88PcNibyLNzpmaGNzPdXmtodY+2W9v1qbA1tbqm7TOhT7PZM2DXoFvZdBPgnmDXoC8BPA1oevxqbZGzWAdIpnb7/e3JDexN5EyW9tzUlHiDvYmlaVF7cJqE8mC3W+25nD0ccO+m5JppCQU81W7vsHOmRUvLw2m3eBYSMYqgPR4LLQ+j3bXsHzI9oK3lIbS7tdAQQctVQ3iEZ9Jb3UF7LOiQ37U5yaVUr/n68hnPZkXNnIza1Z6wG50+SO+LEMCtoz+0aXEPPM2bIC+uFjua3h+jF7ZWfsWl/d5rQz2cwQw4yn6nXsLIOUa8JC07rgJ85NIa9YNRZiW9tF0Dn2k7kXeJW+DphYX6I/cEHZ7OogYcpVWj9httxzU8FVfAURcV6gIncAIncAIncAIncAKnW8jAx3Pgw9CeyatjJa+YnmUBYr0CBEtsixWRZeKstNwgNxm3fBFZu02iRw7TJmHRCNQwV3+cRiC2ui3SzLlSYz6b8aO3K0fW8pAN+Rw54VDV+kNVHBvkYOz6g7E54J7m7GsRbUjgMxfRICbkQgGPsNRg1pIDk51WEd1CrZ1Yh70oZ12gh3UFZ7mIDOmNgyC1VUtRYedMC3I1k0oePLJ2j9RVzYBrabcEJb3LfpHBlYaWu2oCal3XcU1QQZZGM5Cr9ojS67xzWTtcyxHBEFS7EQXcEc3W0PS0kD0VOLpoXNuW2fqjG+gtoOiisqvKDmIfbG7PradKkJtAB+mGod1UZCAEAz766qJdMKSriprMGAKOnDTQai1DXqCot8+FO6iVLNJqXx5xDyGv7Ig7qNlahvSiLt3DEZM3/XXV7FT1eE5XQ1Qa7QlaZmUJ4Bp1RG9Tba6AW3QQEDiB91fmjwh8b0V/iWUGkZYdEHgE4DQpxiaFlya9FAJn4MPQfh3gTF4xPbteepYFCJbY1i6xsYjMNon12yTYCLRwq9usH7x21epm1cy5Z8nYks2clu3KtVc5NW1LtyuzIX+xkRPrjW4hRk60h6paJiK0v9PddmWLsUHxGLbfQ95Ea/jW9dggB2M5+n2M0W8uN+D6jvXXd3BBDVcwrb+CKRJ0S9jqwLUSSpqw0duUTYGXoHu4SHNn0oZtArwGfYafnsu5W8E2A16y6dYeTCknY8nAFHgu52Jh20upXmSOxC3wUnB0qfEIUyPPqGUZNYIat8BrlZoR+Ncga29Odg98u1BLZgYp8h1WF6Nr4Jfgr2n8zlVMHx5AuwOOhO8NsnvgpYu29tNgUf6OMMBXEUIwln9FJ+xdcgYiOgAAAABJRU5ErkJggg==", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFwAAACACAYAAACGEw4MAAAEYUlEQVR42u2dMU5kMQyGaSkQVHRUSBS7zYoDcIsRx6ClpNwzUG09d+AY9HuTWaUYaWXlzXsz+W3/dly4QcybN5/+OLaTOFe3N9dXZXZWEAp4Aaex99eHj54V8EHbvdzvGsiv3z++//75dTjH2mfaZ9szCviKfb497s8FvGbtmQXcADQreHfXseIeDu+vD4fnp7vD7c31SWv/0/63febUM71dDR3oz7fHVbhbrT2LDbz5Fy5NhEjQW8G3d0kL/Pnp7ueS29jiMkatfceSu2nvlgr4EmwL0D3wntBdYLfJzRq0tPYOHtCnhO0JfVrYXtDVgEeAfQp6KOCRYFtDV6noRYO9BF2jEqmq7hb3RoF9NBmrUwOXWWQ02EfTzEbVopJIrmTNtSCjFrWJUjNTbEC2VhERKke6FpWJcvdyD/3x7Xlr9W7t70RNoNQT5RbQmuA1JlD4ag1qmPfi4q2Gmj9koQuxagRVN6qm3YPdooXe5NX+1quxo6DLWrorcLly41nb0KzdIFeKoO7Eu5CkBR3pVmDuBP3DLo1/e9DRQnABLn8YOiIYSTbkuyEiJ9S7UbgTGQ0gYl6ZG4xGTyi3QuFOtLI6pGtBuRXIkB1Rj0xukPtFZBQ1khTJUXipW4EMV+ZyKNKXI9yee7KjXfBHigORBLn6bzlMLdZXR9wfwo8P/4ARv4hOm7VHpJxvXIAzuxMNt5IGuPaOp7DAkRlmdOCXhIZuw9NqwkRPnKNu0A04siBkGVkV8OzAUSFWVOCjoWwBZwdeLqV8eEUp7GGhZ3ZciQ974hMxta9aShWvqjwbpjxbCxC1xJZvia0WkY0XkWfcJoHafVUbgYzD2NrqZjzB12bOCFvdZtuuTAN8lg35cgSOHJatIyfG+UIdqooGPPOxQaoTEDMcjNUoJdfRb6MqYTU3cCojV/sO44pmNaiJdPQ7YwsmzVPI1WTMYQmw2ugZqrsaRToscE/fCtVS3dM3+92qbsqubpmgh+hbGKVh+7lpPLrT8jRXEjCoe5pLN1jUnf5aGTZ1p7o4KYK601wNhhgVVvf7pLj8Loq6U1zvGEndIS8wjazukFf0avYjtLibLRRs9JYMa3WHAx5d3aGAy5g9orpDAc+g7jDAs6g7DPAs6qYH3ivpRlY3NfBemh9d3ZTAlxYqECm8t7rDFK9Q5VlvddMA11Q1k7opgGurmkndrsAtVM2mbjfgVqpmU7c5cEtVWzRPoAZurWrtxgmhtrpZbYdgU7c6cC9Vs6pbDfipbW0em3q8IxPTIycW5yjXznQi93dTAfdWtey5wuRK4MB7/tpT1drNJ12BazWFGVE1i89Wb25gBVv2oGL01yrApbot3Ig8g8OuaihwZNPIrKqm7wiUTdVqwDVOp2VQdRjgWVRN71KyqZp60syoasqwMLOq6RKf7KqmSe1nUTVF8WomVZuWZ884a7nPDNp8AeKUZVe1yRLbxjOW+1lAm63aHw+5/m8zKTr8Oc0CXlbAme0fehsI25xa+KUAAAAASUVORK5CYII=", "92:128"],
  ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKYAAACACAYAAACBfRJcAAAG/klEQVR42u2dO67dNhCGb+siSCp3rgyksJvAC/AuLrwMty5deg2uUmcPXob77MQBiwsIE0qHEv8hZ6ivmO4cPciP8xb59Ptvr54QJJowCAhgIsitwPzw5x/vv3x689XKXSe1NhbZxiP1BDx/fP38799//Xok5XerQlgW5ffPb/9pGYetlP+U/wKmeDLOTsSPb+9+rgbk2THYk4iA3m5CVgCyLDIVlNuFGwnQ9Kb7x7d3ZcUX4P4nzx9fLwXnEZBfPr3ZHYetlN+U30a3LKkc+tpkPJqIIgVe87+vq1iJsvhaxuDMwo1g3lNMTM25PzshWbXmHpQ9QLYCOhPO8BOzM2CXJiCb1uyxElekZuJnjVM6TXEVyppJzwalUkue0Z4z4EwFpVojZIKyZ0GelXKv2XCmiLy/f34rG/ToYNYW5Ugoj+Ac6XPezqeKDmYEKI/gvB2Yisg7O5iRoJwN53KRd1YwrbXwjL57ffMR/uZykXdGMGvjEAXKvTywt7+5XOSdEczoUM4oUoSBUhl5ZwLTZiEi+JWt/qZnO+Hy1YzoYNqGlKhQji5S3KKaERVMm4lQasuXLqLWrqOrWrO8Q2owRwc5GcD00pZWq3lfPy2YUaCMBKbVll4Bildg5a01l4y8M4DpEfid6OLvlvLMnmM5FMoIzn0EMK2v7QHlthO91vmuvqc66b5k5B0dTLW2bKnMeFSWPLXmraCMAKa1JL2+9plattrPt/dWVoOWDXKigmnN6uhqjNqke33I5todFLGKMRtMpSWx3eYtlRhbaerNI3s1X6drQuidzJlgqoOeq9rKU2urgqBUTQgvznZWMJUZCqstz/h3VpH0ak2PhLtcW3qVGFXgRwGz183p9e2UWtMGQSHA9MjJNUSd6cC0vt3saFidHVB3HYWsYBxBmRVMpYZSmU6la6GOzkNFmS1QZgVTOU4q7aTU4uroPCSYR5s+ZQTTms1IAHgtmN5ke/jy2otWyAym0g9Xm0yli6FMG4UddLvyMoOpXLzqIEO56JW18zDpoke7ja0CpnLbwJWfb3qC/SDy3r1HZjAjdo57RedpS5I1KPf8pqxgerk6yv7HiM84bYsX6488epGsYKo+ofCornhUpVSfXLi3vbXKo9WVFUxVOsZ7C8VozzmkUVhxnMcKYPYEFlv/0mMD/23aqMfPVAVAU4/8OKPqVwAz6vc1nn5m2M93S57MHh13pSqQEUyvwoDH1izRnjXNkSIZwYymhTJpd8BMEJGP2jteFQApInPATBCRe28uoC6dKhYSYCYAc9RuvirXAzABEzABc91UUcRgDTB55pDPDJgJutazg3klbw2Ywc2id/PGiGaOK+4HYN4gkMgYsAEmYAImYAImYAImYAImYAImYAImYGo6i3o6wrOCue24v9JhBJjUyUNqesAETMDElGPKAZPgh+AHMAETMAETMAETMAETMAETMAETMAGTRmHA5NMKPq0ATJ6Zj9GYZD7fBUw2PGDDA8AETMBkUy021QJMtiFkG0I2bmXjVsBkq2u2uuZwAA4HAEyOU7nBcSqAyQFUgMmRfWGbN8Ic2QeY43w3DjkFzDDPzrHQgBkyAFIeVB/9+QBz8LP3lPo88pnK/KWydAqYif1MRdrIHkYbxQcGzAGi7GZXp41UaSJF1zpgDgbTE4Aec6404+oFA5iDRGkyVdG5VzSucDEAc5AotZNNtl8xm9a96EmqewRlgDnpHZQgXNFQSg3uUZUCzEnv0Gs6bc7wjNa02rInd+mV+AfMgaJMG/VoTaW29CqVAubE9+iNzq3WbPHtrK/bqy29up4Ac7B4aquWd6r8PlQ0DpiTwFRHwzbwOHov+zv1vXuT6oA5EUx17bxmTmt+nvVve90I78+KAXOCqIOgmknfmlXrPnjcU/0dEmAuojVrcO6J4l7emzAA5iRRfXJxFk6P+/R8QgGYwcBUJ9yPEt7e1/cYG8AMpDV7o2QbMZcAp4j6ut7aEjCDvZdSq3nJCG0JmAHey1ZilNpNLVZbemxVA5hBwPSoxnjJ2SoTYCYH01aDIsJZqRq9B8zFwfSqzKikpbIEmIuC6VHL9vArR40bYAJnOCgBM+B71vzNGXDWoPT2K28L5uhzGVX+5mg4a1CO8CvTg3k1MBiVHPaCs7fb/EpX/AwoU4GpaHqYPdgKOD2jdWtRZo5TGjCt73V2gmY58R4+p1p71rTkaJ8yLZi1htdWOK0Jz6AtW+BUbxsYBcp0YNbSKQW6vcBgb+CzvfNRJ/p2kbYESC9dR3vX8Th44BZgHmmPxu7tp8xS3v8I0KtSrjlbS6YG8yqcUTRBlAUayWwvA+Zey9iBH/a8EpQWUJuxaJHyn4hALgHmdnJKQGNlVRhb0kzZx+PprpOHACaCACayhvwH8JvrGTPwcPoAAAAASUVORK5CYII=", "166:128"],
];

// Texts come in Spanish and English: `tw("hola", "hello")` gives { text, textEn }; `tw(es, en, "labelText")` gives labelText/labelTextEn.
const tw = (es, en, k = "text") => ({ [k]: es, [k + "En"]: en });

// ---- The sections: the same collections `home` and `browse` already use (ROWS), plus two of the person's own ---------------
const TAB_NAMES = {
  films: ["Películas", "Films"],
  cartoons: ["Animación", "Animation"],
  mine: ["Mis direcciones", "My addresses"],
  list: ["Mi lista", "My list"],
};
const TAB_ICONS = { films: "movie", cartoons: "star", mine: "link", list: "heart" };
// "Mis direcciones" shows only when the person filled addresses in Configurar; "Mi lista" is always there.
function screenTabs() {
  return [...ROWS.map((r) => r.id), ...(sources().length ? ["mine"] : []), "list"];
}

// Moods: tiles that open "Ver todo" already filtered by an archive.org subject (each one checked to have titles in its collection).
const MOODS = {
  films: [["comedy", "Comedia", "Comedy"], ["horror", "Terror", "Horror"], ["science fiction", "Ciencia ficción", "Sci-fi"], ["western", "Westerns", "Westerns"], ["film noir", "Cine negro", "Film noir"], ["silent", "Cine mudo", "Silent film"]],
};
const MOOD_ROLES = ["primaryContainer", "surfaceVariant"]; // alternating tile colours
const subjectClause = (subject) => ' AND subject:("' + subject.replace(/"/g, "") + '")';
// The carousel's third line ("Película · 1938 · Comedia") names the first genre an item has among these.
const GENRES = [["comedy", "Comedia", "Comedy"], ["horror", "Terror", "Horror"], ["science fiction", "Ciencia ficción", "Sci-fi"], ["western", "Western", "Western"], ["film noir", "Cine negro", "Film noir"], ["silent", "Cine mudo", "Silent film"], ["crime", "Crimen", "Crime"], ["musical", "Musical", "Musical"], ["drama", "Drama", "Drama"]];
const genreOf = (doc) => {
  const subjects = [].concat(doc.subject || []).join(";").toLowerCase();
  return GENRES.findIndex((g) => subjects.includes(g[0]));
};

// ---- Compact titles: [identifier, title, year, kind, ref?, overview?, genre?] -------------------------------------------------
// The state may hold 64 KB, so a title is a short array and `card()` rebuilds the KinoItem Kino's cards want.
const compact = (c, overview, genre) => [c.id, c.title.slice(0, 80), c.year || "", c.kind, c.ref === c.id ? "" : c.ref, overview || "", genre ?? -1];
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

// ---- Loading a section (only in screenEvent) -------------------------------------------------------------------------------
const RAIL_SIZE = 20;
const DECADES = [1930, 1920, 1910];
const MAX_HERO = 5;
const tabCache = new Map(); // the runtime may close when idle: the state, not this, is the source of truth; this only saves requests

// A collection = the carousel + Top 10 (the same most-downloaded list) + rows, asked all at once. A row that fails is left out;
// only if all fail the section fails.
async function loadCollection(row) {
  const asks = [
    { id: "top", query: row.query }, // most downloaded: feeds the carousel and the Top 10
    { id: "new", title: "Recién agregados", titleEn: "Recently added", query: row.query, sort: NEWEST },
    // `year:[a TO b]` is archive.org's own range syntax: a decade per row.
    ...DECADES.map((d) => ({ id: "d" + d, title: "Años " + (d % 100), titleEn: "The " + (d % 100) + "s", query: row.query + " AND year:[" + d + " TO " + (d + 9) + "]" })),
  ];
  const done = await Promise.allSettled(asks.map((a) => docs(a.query, RAIL_SIZE, 1, a.sort)));
  if (done.every((r) => r.status === "rejected")) throw done[0].reason;
  const rails = [];
  asks.forEach((a, i) => {
    const items = done[i].status === "fulfilled" && a.id !== "top" ? done[i].value.map((d) => compact(toItem(d, row.kind))) : [];
    if (items.length) rails.push({ id: a.id, title: a.title, titleEn: a.titleEn, items });
  });
  const lead = done[0].status === "fulfilled" ? done[0].value : (done.find((r) => r.status === "fulfilled" && r.value.length) || { value: [] }).value;
  const hero = lead.slice(0, MAX_HERO).map((d) => { const t = toItem(d, row.kind); return compact(t, t.overview ? t.overview.slice(0, 140) : "", genreOf(d)); });
  const top = lead.length >= 10 ? lead.slice(0, 10).map((d) => compact(toItem(d, row.kind))) : [];
  return { hero, top, rails };
}

// "Mis direcciones": one row per address (or category), exactly the rows `home` builds, each with its own "Ver más" ref.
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
  return { hero: [], top: [], rails: done.filter((r) => r.status === "fulfilled" && r.value.items.length).map((r) => r.value) };
}

async function tabData(tab, fresh) {
  if (tab === "list") return null; // read from kino.storage at render time, no network
  if (fresh) tabCache.delete(tab);
  if (!tabCache.has(tab)) tabCache.set(tab, tab === "mine" ? await loadMine() : await loadCollection(ROWS.find((r) => r.id === tab)));
  return { tab, ...tabCache.get(tab) };
}

// What Kino does the moment a section's answer lands: hide the skeleton the tap showed, show the page again.
const LOADED = [{ hide: "tabLoading" }, { show: "homeScroll" }];
const LOADING = [{ show: "tabLoading" }, { hide: "homeScroll" }]; // a tap shows skeletons at once (local ops, no round trip)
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

// ---- The context: what the device offers ---------------------------------------------------------------------------------
// `caps` says what this Kino draws ("immersive"...); `insets` is the safe area in dp (status bar, gesture bar) the floating
// controls must keep clear of. Both are missing on an older Kino: draw the plain layout then.
const dp = (v) => Math.min(400, Math.max(0, Math.round(Number(v)) || 0));
function look(c) {
  const insets = c.insets && typeof c.insets === "object" ? c.insets : {};
  const caps = Array.isArray(c.caps) ? c.caps : [];
  const tv = c.device === "tv";
  return { tv, immersive: caps.includes("immersive") && !tv, top: dp(insets.top), bottom: dp(insets.bottom), left: dp(insets.left), right: dp(insets.right) };
}
// Style values come from fixed scales (see "Layout, style" in the guide): snap a number up to the next one.
const SIZES = [16, 24, 32, 40, 48, 64, 80, 96, 120, 160, 200, 240, 320, 400, 480, 560, 640];
const SPACES = [0, 4, 8, 12, 16, 24, 32, 48];
const snap = (n) => SIZES.find((x) => x >= n) || SIZES[SIZES.length - 1];
const sp = (n) => SPACES.find((x) => x >= n) ?? 48;

// ---- Pieces of the tree ---------------------------------------------------------------------------------------------------
const PAD = { compact: 12, expanded: 24 }; // per-size values: a phone gets 12 dp, a tablet or TV 24
const GRID = { compact: 3, medium: 4, expanded: 6 };
const HERO_H = { compact: 480, expanded: 400 };
const PILL_H = 48;
const FILL = { top: 0, left: 0, right: 0, bottom: 0 };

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
const heroSkeleton = (key) => ({ type: "Skeleton", key, shape: "block", height: HERO_H });
const gridSkeleton = (key, hidden) => ({
  type: "Column", key, ...(hidden ? { hidden: true } : {}),
  children: [{ type: "GridView", key: key + "Grid", columns: GRID, gap: 12, children: [0, 1, 2, 3, 4, 5].map((i) => ({ type: "Column", key: `${key}${i}`, gap: 8, children: [{ type: "Skeleton", shape: "block", height: 160 }, { type: "Skeleton", shape: "line", lines: 2 }] })) }],
});

// One carousel page, drawn in layers inside a Stack: the picture (cover), the dark scrim, then the text and buttons on top.
const slide = (c, i, L) => {
  const t = { id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3] };
  const g = c[6] >= 0 ? GENRES[c[6]] : null;
  const kind = c[3] === "series" ? ["Serie", "Series"] : ["Película", "Film"];
  const sideL = sp(20 + L.left), sideR = sp(20 + L.right);
  return {
    type: "Stack", key: "slide-" + c[0], h: HERO_H, onTap: { go: { title: goTitle(t) } },
    children: [
      { type: "Image", key: "slideImg-" + c[0], url: card(c).poster, fit: "cover", h: HERO_H, alt: c[1], positioned: FILL },
      { type: "Image", key: "scrim-" + c[0], url: SCRIM, fit: "cover", h: 240, alt: "", positioned: { left: 0, right: 0, bottom: 0, height: 240 } },
      { type: "Column", key: "slideText-" + c[0], gap: 12, positioned: { left: sideL, right: sideR, bottom: 16 }, children: [
        // a coloured label box: `background` takes a colour role, here the accent
        { type: "Row", key: "slideTagBox-" + c[0], alignSelf: "start", padding: { x: 8, y: 4 }, radius: "small", background: "primary", children: [
          { type: "Text", key: "slideTag-" + c[0], style: "label", bold: true, ...tw("MÁS VISTO #" + (i + 1), "MOST WATCHED #" + (i + 1)) },
        ] },
        { type: "Text", key: "slideTitle-" + c[0], style: "h1", bold: true, maxLines: 2, text: c[1] },
        { type: "Text", key: "slideSub-" + c[0], style: "caption", color: "muted", maxLines: 1,
          text: [kind[0], c[2], g && g[1]].filter(Boolean).join(" · "), textEn: [kind[1], c[2], g && g[2]].filter(Boolean).join(" · ") },
        { type: "Row", key: "slideButtons-" + c[0], gap: 8, crossAxisAlignment: "center", children: [
          { type: "ElevatedButton", key: "watch-" + c[0], flex: 1, icon: "play", ...tw("Ver ahora", "Watch now", "labelText"), onPressed: { go: { play: goTitle(t) } } },
          { type: "TextButton", key: "info-" + c[0], ...tw("Más info", "More info", "labelText"), onPressed: { go: { title: goTitle(t) } } },
        ] },
      ] },
    ],
  };
};

// The carousel autoplays (6 s) and reports the page it settled on, so the "Mi lista" button below knows which title it is for.
function heroNode(hero, state, L) {
  const pages = hero.map((c, i) => slide(c, i, L));
  const at = Math.min(Math.max(Number(state.slide) || 0, 0), hero.length - 1);
  const inList = favs().some((f) => f[0] === hero[at][0]);
  return [
    hero.length === 1 ? pages[0] : { type: "PageView", key: "hero" + hero.length, h: HERO_H, autoPlayMs: 6000, onPageChanged: "slide", children: pages },
    { type: "Row", key: "heroActions", mainAxisAlignment: "end", children: [
      { type: "TextButton", key: "fav", icon: inList ? "check" : "add", ...(inList ? tw("En Mi lista", "In My list", "labelText") : tw("Añadir a Mi lista", "Add to My list", "labelText")), onPressed: { event: "fav", arg: hero[at][0] } },
    ] },
  ];
}

const heading = (key, es, en) => ({ type: "Text", key, style: "h5", bold: true, ...tw(es, en) });
// Regular rows: Kino's own Home row (`titleRail`), small poster cards, no backdrop (a backdrop makes the cards wide).
const rail = (r) => ({ type: "titleRail", size: { compact: "small", medium: "medium", expanded: "medium" }, key: "rail-" + String(r.id).replace(/[^A-Za-z0-9_-]/g, "_"), title: r.title, titleEn: r.titleEn || r.title, ...(r.ref ? { ref: r.ref } : {}), items: r.items.map(card) });

// Top 10: a big outlined number overlapping each poster. Image + Stack with `positioned`: the number is drawn over the poster's edge.
function top10Node(items) {
  const h = 160, numH = 120, posterW = Math.round((h * 2) / 3);
  const cell = (c, i) => {
    const [url, aspect] = NUMBERS[i];
    const [aw, ah] = aspect.split(":").map(Number);
    const numW = Math.round((numH * aw) / ah), lap = Math.round(numW * 0.45);
    return { type: "Stack", key: "top-" + c[0], w: snap(numW - lap + posterW), h, onTap: { go: { title: goTitle({ id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3] }) } }, children: [
      { type: "Image", key: "topPoster-" + c[0], url: card(c).poster, aspect: "2:3", fit: "cover", h, w: snap(posterW), radius: "medium", alt: c[1], positioned: { left: numW - lap, top: 0 } },
      { type: "Image", key: "topN-" + c[0], url, aspect, fit: "contain", h: numH, w: snap(numW), alt: String(i + 1), positioned: { left: 0, bottom: 0 } },
    ] };
  };
  return { type: "Column", key: "top10", gap: 8, children: [
    heading("top10Title", "Top 10 más vistos", "Top 10 most watched"),
    { type: "SingleChildScrollView", key: "top10Row", direction: "horizontal", gap: 16, children: items.slice(0, 10).map(cell) },
  ] };
}

// Mood tiles: a grid of coloured boxes; a tap opens "Ver todo" already filtered by that subject.
function moodsNode(tab) {
  const moods = MOODS[tab] || [];
  const tile = (m, i) => ({
    type: "Column", key: "mood-" + i, fill: true, h: 80, radius: "medium", background: MOOD_ROLES[i % 2], crossAxisAlignment: "center", mainAxisAlignment: "center",
    onTap: { event: "mood", arg: tab + "|" + m[0] },
    children: [{ type: "Text", key: "moodLabel-" + i, style: "h5", bold: true, textAlign: "center", ...tw(m[1], m[2]) }],
  });
  return { type: "Column", key: "moods", gap: 8, children: [
    heading("moodsTitle", "¿Qué te provoca?", "What are you in the mood for?"),
    { type: "GridView", key: "moodsGrid", columns: 2, gap: 8, children: moods.map(tile) },
  ] };
}

// A friendly error with a way out: the person is never left on a dead end.
const failure = (key, retryEvent, retryArg) => ({
  type: "Column", key, gap: 12, crossAxisAlignment: "center", padding: 16,
  children: [
    { type: "errorState", key: key + "State", icon: "warning", ...tw("No pudimos cargar", "We could not load this", "title"), ...tw("archive.org no respondió. Revisa tu conexión e inténtalo otra vez.", "archive.org did not answer. Check your connection and try again.") },
    { type: "ElevatedButton", key: key + "Retry", icon: "refresh", ...tw("Reintentar", "Try again", "labelText"), onPressed: { event: retryEvent, ...(retryArg ? { arg: retryArg } : {}) } },
  ],
});

const emptyTile = (key, icon, es, en, textEs, textEn) => ({ type: "emptyState", key, icon, ...tw(es, en, "title"), ...tw(textEs, textEn) });

// The page of the current section: [carousel (or the room the floating controls need), the rows in a padded Column].
// Once, on a phone: invite the person to pin the plugin to Android's home screen (go.addShortcut; the launcher confirms).
const askPin = (L) => !L.tv && (() => { try { return !kino.storage.get("pin1"); } catch { return false; } })();
// flat on purpose (a Column, no Card): the node depth limit is 10
const pinInvite = (side) => ({ type: "Column", key: "pinWrap", padding: { ...side, top: 16, bottom: 8 }, crossAxisAlignment: "stretch", children: [
  { type: "Column", key: "pin", background: "surfaceVariant", radius: "large", padding: 16, gap: 12, children: [
    { type: "Row", key: "pinRow", crossAxisAlignment: "center", gap: 12, children: [
      { type: "CircleAvatar", key: "pinAv", radius: 20, text: "IA" },
      { type: "Text", key: "pinHead", style: "p", bold: true, flex: 1, ...tw("Agrega Internet Archive a tu pantalla de inicio", "Add Internet Archive to your home screen") },
    ] },
    { type: "Text", key: "pinSub", style: "caption", color: "muted", ...tw("Ábrelo de un toque, sin buscarlo en Kino.", "Open it with one tap, without looking for it in Kino.") },
    { type: "Row", key: "pinBtns", fill: true, justify: "end", gap: 8, children: [
      { type: "TextButton", key: "pinNo", ...tw("Ahora no", "Not now", "labelText"), onPressed: { event: "pinNo" } },
      { type: "Button", variant: "primary", key: "pinYes", icon: "add", ...tw("Agregar", "Add", "labelText"), onPressed: { event: "pinYes" } },
    ] },
  ] },
] });

function pageNodes(state, tab, L) {
  const side = { top: 0, bottom: 0, start: sp(16 + L.left), end: sp(16 + L.right) };
  const gapTop = { type: "Spacer", key: "heroGap", h: snap(L.immersive ? L.top + 64 : 8) }; // keeps rows clear of the floating controls
  const rows = (children) => ({ type: "Column", key: "homeRows", gap: 24, padding: side, crossAxisAlignment: "stretch", children });
  const end = { type: "Spacer", key: "homeEnd", h: snap(L.bottom + 16) };
  if (tab === "list") {
    const mine = favs();
    if (!mine.length) return [gapTop, rows([emptyTile("emptyList", "heart", "Tu lista está vacía", "Your list is empty", "En el carrusel de cada sección pulsa «Añadir a Mi lista».", "In any section's carousel press “Add to My list”.")]), end];
    // A Row per title: the ListTile opens the title (it takes the room), the button beside it removes it (a ListTile's own
    // `trailing` may only be an icon, a picture or a text, never a button).
    return [gapTop, rows([heading("listTitle", "Mi lista", "My list"), ...mine.map((c) => ({
      type: "Row", key: "favRow-" + c[0], crossAxisAlignment: "center", children: [
        { type: "ListTile", key: "fav-" + c[0], flex: 1, title: c[1], subtitle: c[2] || undefined,
          leading: { type: "Image", key: "favImg-" + c[0], url: card(c).poster, width: 48, aspect: "2:3", alt: c[1] },
          onTap: { go: { title: goTitle({ id: c[0], ref: c[4] || c[0], title: c[1], kind: c[3] }) } } },
        iconButton("unfav-" + c[0], "delete", "Quitar de Mi lista", "Remove from My list", { event: "unfav", arg: c[0] }),
      ] }))]), end];
  }
  if (state.error) return [gapTop, rows([failure("tabError", "retry")]), end];
  const data = state.data && state.data.tab === tab ? state.data : null;
  if (!data) return [heroSkeleton("heroSkeleton"), rows([railSkeleton(1), railSkeleton(2)]), end];
  const out = [];
  // The invitation goes first. Immersive: the carousel runs under the status bar and the floating controls, so a spacer keeps the card clear of them.
  const pin = askPin(L);
  if (pin) out.push(...(L.immersive ? [gapTop] : []), pinInvite(side));
  if (data.hero.length) out.push(...heroNode(data.hero, state, L));
  else if (!pin) out.push(gapTop);
  const body = [];
  if (data.top.length === 10) body.push(top10Node(data.top)); // a Top 10 needs ten
  data.rails.forEach((r, i) => {
    body.push(rail(r));
    if (i === 0 && MOODS[tab]) body.push(moodsNode(tab)); // the moods sit after the first row, between the others
  });
  if (!data.rails.length && !data.top.length) body.push(emptyTile("emptyTab", "info", "Nada por aquí", "Nothing here", "Esta sección no tiene títulos todavía.", "This section has no titles yet."));
  // "Ver todo": the whole collection in a grid you can sort, filter by decade and keep loading (the `all` route below).
  if (tab !== "mine") body.push({ type: "Row", key: "seeAll", mainAxisAlignment: "end", children: [{ type: "ElevatedButton", key: "seeAllBtn", icon: "arrow_forward", ...tw("Ver todo", "See all", "labelText"), onPressed: { event: "all", arg: tab } }] });
  return [...out, rows(body), end];
}

// ---- Search: a field floats over the page, results replace it --------------------------------------------------------
// Local `ui` operations run at once, with no round trip: they hide and show nodes by key (at most 8 per action).
const searchOpenOps = (L) => [...(L.tv ? [{ hide: "tvNav" }] : L.immersive ? [{ hide: "menuPill" }, { hide: "searchHolder" }] : []), { show: "searchBar" }, { show: "found" }, { focus: "q" }];
const searchCloseOps = (L) => [{ hide: "searchBar" }, { hide: "found" }, { clear: "q" }, ...(L.tv ? [{ show: "tvNav" }] : L.immersive ? [{ show: "menuPill" }, { show: "searchHolder" }] : [])];
// A search submitted: draw skeletons at once, the answer swaps the results in.
const SEARCHING = { ui: [{ show: "searchLoading" }, { hide: "foundBody" }], event: "search" };
const SEARCHED = [{ hide: "searchLoading" }, { show: "foundBody" }];

function foundBody(state) {
  if (state.searchError) return failure("searchError", "search", state.searchQ);
  if (!Array.isArray(state.found)) return { type: "Text", key: "searchHint", color: "muted", padding: 16, ...tw("Escribe un título y pulsa buscar.", "Type a title and press search.") };
  if (!state.found.length) return emptyTile("noResults", "search", "Sin resultados", "No results", "Prueba con otro título o con el nombre original.", "Try another title or the original name.");
  return { type: "titleGrid", key: "foundGrid", columns: GRID, items: state.found.map(card) }; // a tap opens the title page in Kino
}

// ---- The main view ---------------------------------------------------------------------------------------------------------
function mainView(c) {
  const state = c.state || {};
  const L = look(c);
  const tabs = screenTabs();
  const tab = tabs.includes(state.tab) ? state.tab : tabs[0];
  const close = { ui: searchCloseOps(L), event: "searchClosed" };
  const headH = snap(L.tv ? 64 : L.immersive ? L.top + 8 + PILL_H + 8 : 64);
  const topPad = L.immersive ? L.top + 8 : 8;

  const search = { ui: searchOpenOps(L), event: "searchOpened" };
  // The floating controls (phone): a pill with the name and a chevron (it opens the sections menu) and a round search button.
  // Kino draws its own Close at the top end, so the search button keeps ~56 dp clear of it.
  const pill = { type: "Row", key: "menuPill", gap: 4, crossAxisAlignment: "center", padding: { top: 0, bottom: 0, start: 16, end: 8 }, h: PILL_H, radius: "full", background: "surface",
    onTap: "menu", ...tw("Menú", "Menu", "tooltip"), positioned: { top: topPad, left: L.left + 12 },
    children: [{ type: "Text", key: "pillName", style: "h5", bold: true, maxLines: 1, text: "Internet Archive" }, { type: "Icon", key: "pillChevron", name: "expand_more" }] };
  const searchHolder = { type: "Stack", key: "searchHolder", w: PILL_H, h: PILL_H, radius: "full", background: "surface", positioned: { top: topPad, right: L.right + 56 },
    children: [iconButton("searchButton", "search", "Buscar", "Search", search)] };
  // The TV: the sections as tabs in a row on top (the D-pad walks them), then search.
  const tvNav = { type: "Row", key: "tvNav", gap: 8, crossAxisAlignment: "center", positioned: { top: 8, left: 48, right: 48 }, children: [
    { type: "Text", key: "tvName", style: "h4", maxLines: 1, text: "Internet Archive" },
    { type: "TabBar", key: "tvTabs", flex: 1, divider: false, value: tab, onChanged: { ui: LOADING, event: "tab" }, tabs: tabs.map((t) => ({ value: t, ...tw(TAB_NAMES[t][0], TAB_NAMES[t][1], "label") })) },
    iconButton("tvSearch", "search", "Buscar", "Search", search),
  ] };
  const searchBar = { type: "Row", key: "searchBar", hidden: true, gap: 4, crossAxisAlignment: "center", h: PILL_H, radius: "full", background: "surface", padding: { top: 0, bottom: 0, start: 4, end: 8 },
    positioned: { top: L.tv ? 8 : topPad, left: L.tv ? 48 : L.left + 12, right: L.tv ? 48 : L.right + 64 },
    children: [
      iconButton("closeSearch", "arrow_back", "Cerrar búsqueda", "Close search", close),
      { type: "TextField", key: "q", flex: 1, kind: "search", maxLength: 200, ...tw("Buscar en Internet Archive", "Search Internet Archive", "hintText"), onSubmitted: SEARCHING, trailingIcon: "search", ...tw("Buscar", "Search", "trailingLabel"), onTrailingTap: SEARCHING },
    ] };

  const page = { type: "SingleChildScrollView", key: "homeScroll", positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: pageNodes(state, tab, L) };
  const loading = { type: "SingleChildScrollView", key: "tabLoading", hidden: true, positioned: L.tv ? { top: headH, left: 0, right: 0, bottom: 0 } : FILL, children: [heroSkeleton("loadingHero"), { type: "Column", key: "loadingRows", gap: 24, padding: PAD, children: [railSkeleton(7), railSkeleton(8)] }] };
  const found = { type: "Column", key: "found", hidden: true, background: "surface", positioned: FILL, children: [
    { type: "Spacer", key: "foundTop", h: headH },
    { type: "SingleChildScrollView", key: "foundScroll", flex: 1, padding: PAD, children: [gridSkeleton("searchLoading", true), { type: "Column", key: "foundBody", children: [foundBody(state)] }] },
  ] };
  const floating = L.tv ? [tvNav] : L.immersive ? [pill, searchHolder] : [];

  // Without "immersive" in caps (an older Kino) the plain layout: one compact bar, menu / search / settings in it.
  const appBar = {
    type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false,
    leading: iconButton("close", "close", "Cerrar", "Close", { go: { close: true } }),
    title: { type: "Text", key: "brand", style: "h4", maxLines: 1, text: "Internet Archive" },
    actions: [iconButton("menuButton", "list", "Menú", "Menu", "menu"), iconButton("searchButton", "search", "Buscar", "Search", search), iconButton("settingsButton", "settings", "Ajustes", "Settings", "openSettings")],
  };
  return {
    type: "Scaffold",
    ...(L.immersive ? { immersive: true } : {}),
    ...(state.searching ? { onBack: close } : {}), // Back closes the search first, then the screen
    ...(L.immersive || L.tv ? {} : { appBar }),
    // One Stack: the page at the bottom, the floating controls on top (drawn and focused in this order).
    body: { type: "Stack", key: "cine", children: [page, loading, found, ...floating, searchBar] },
  };
}

// ---- Route "all": a grid of the whole collection with filters and "load more" -------------------------------------------
const SORTS = { downloads: "downloads desc", recent: NEWEST, title: "titleSorter asc" };
const GRID_PAGE = 30;
const GRID_MAX = 150; // titles live in the state (64 KB): stop here
async function gridPage(tab, sort, decade, page, topic) {
  const row = ROWS.find((r) => r.id === tab);
  const query = row.query + (decade !== "all" ? " AND year:[" + decade + " TO " + (Number(decade) + 9) + "]" : "") + (topic ? subjectClause(topic) : "");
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
    appBar: { type: "AppBar", mergeWithKinoBar: true, dense: true, divider: false, leading: back, ...(g && g.topic ? tw(g.topicLabel[0], g.topicLabel[1], "title") : tw(names[0], names[1], "title")) },
    body: { type: "SingleChildScrollView", key: "all-" + row.id, padding: PAD, gap: 12, children: [
      chip("sort", [{ value: "downloads", ...tw("Más vistos", "Most watched", "label") }, { value: "recent", ...tw("Recientes", "Recent", "label") }, { value: "title", ...tw("Título", "Title", "label") }], g ? g.sort : "downloads"),
      chip("decade", [{ value: "all", ...tw("Todas", "All", "label") }, ...(row.id === "films" ? [1910, 1920, 1930, 1940, 1950] : [1910, 1920, 1930]).map((d) => ({ value: String(d), ...tw(d + "s", d + "s", "label") }))], g ? g.decade : "all"),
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
    case "open": // the reserved first call: load what the first section shows
      return tabPatch(tabs.includes(state.tab) ? state.tab : tabs[0]);
    case "tab": { // from the sections menu (`arg`) or the TV's tabs (`value`)
      const id = e.arg || e.value;
      return tabs.includes(id) ? tabPatch(id) : null;
    }
    case "menu": // the pill: the sections as a short action list (at most 8 items)
      return { menu: { title: "Internet Archive", items: [
        ...tabs.map((t) => ({ label: TAB_NAMES[t][0], labelEn: TAB_NAMES[t][1], icon: TAB_ICONS[t], onTap: { ui: LOADING, event: "tab", arg: t } })),
        { label: "Ver todo", labelEn: "See all", icon: "list", onTap: { event: "all", arg: ROWS.some((r) => r.id === state.tab) ? state.tab : ROWS[0].id } },
        { label: "Ajustes", labelEn: "Settings", icon: "settings", onTap: "openSettings" },
      ] } };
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
    case "pinYes":
    case "pinNo": { // the "add to your home screen" card: asked once; Add pins Kino's launcher shortcut
      try { kino.storage.set("pin1", "1"); } catch { /* no storage: the card stays */ }
      return e.name === "pinYes" ? { state: { pinned: true }, go: { addShortcut: true } } : { state: { pinned: false } };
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
    case "all":
    case "mood": { // "Ver todo" of a section, or of a mood tile (arg "tab|subject")
      const [t, subject] = String(e.arg).split("|");
      const tab = ROWS.some((r) => r.id === t) ? t : ROWS[0].id;
      const mood = e.name === "mood" ? (MOODS[tab] || []).find((m) => m[0] === subject) : null;
      let grid;
      try {
        const first = await gridPage(tab, "downloads", "all", 1, mood && mood[0]);
        grid = { tab, sort: "downloads", decade: "all", ...(mood ? { topic: mood[0], topicLabel: [mood[1], mood[2]] } : {}), items: first.items, page: 1, more: first.more };
      } catch (err) {
        return { toast: { text: "No pudimos cargar la lista", textEn: "We could not load the list", role: "error" } };
      }
      return { state: { grid }, route: { push: "all", params: { tab } } };
    }
    case "filter": {
      const g = state.grid || {};
      // `arg` is the chip that changed (its new value is `value`); "retry" repeats the current filter.
      const next = { tab: (e.route && e.route.params && e.route.params.tab) || g.tab || ROWS[0].id, sort: g.sort || "downloads", decade: g.decade || "all", ...(g.topic ? { topic: g.topic, topicLabel: g.topicLabel } : {}) };
      if (e.arg === "sort" || e.arg === "decade") next[e.arg] = String(e.value);
      try {
        const first = await gridPage(next.tab, next.sort, next.decade, 1, next.topic);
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
        const next = await gridPage(g.tab, g.sort, g.decade, g.page + 1, g.topic);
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
