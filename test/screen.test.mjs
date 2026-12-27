// The screen (screen / screenEvent) and the widget, built with the kit's own checker and an archive.org made here (no network).
// Every tree goes through checkScreenTree, the way Kino reads it: `dropped` must stay empty, so nothing the plugin draws is lost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createKino } from "../sdk/kino-shim.mjs";
import { loadPlugin } from "../sdk/sandbox.mjs";
import { checkScreenTree, checkScreenAnswer, fakeScreenContext, fakeScreenEvent } from "../sdk/screen.mjs";
import { kitScreenCall } from "../sdk/kit-call.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "kino-plugin.json"), "utf8"));

const doc = (id, title, year = "1950") => ({ identifier: id, title, year, description: "Una película de " + title });
const docsFor = (n, tag) => Array.from({ length: n }, (_, i) => doc(`${tag}${i}`, `${tag} título ${i}`, String(1930 + i)));

/** An archive.org that answers every advancedsearch with docs, or fails when `down` is set. */
function archive({ down = false } = {}) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(String(url));
    if (down) return new Response("{}", { status: 503 });
    const u = new URL(url);
    if (u.pathname !== "/advancedsearch.php") return new Response("{}", { status: 404 });
    const q = u.searchParams.get("q");
    const rows = Number(u.searchParams.get("rows"));
    const page = Number(u.searchParams.get("page"));
    const tag = /(?<!NOT )title:\(/.test(q) ? "found" : /year:\[19[345]0 TO/.test(q) ? "dec" : "film";
    const docs = tag === "found" ? [doc("metropolis", "Metropolis", "1927"), doc("metropolis2", "Metropolis restored", "1927")] : docsFor(rows, tag + page + "-");
    return new Response(JSON.stringify({ response: { docs } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, asked };
}

async function setup(opts, config = {}) {
  const a = archive(opts);
  const { kino } = createKino(manifest, { config, fetchImpl: a.fetchImpl });
  globalThis.kino = kino;
  const { plugin } = await loadPlugin(join(root, "plugin.js"), kino);
  const ctx = (over = {}) => fakeScreenContext(over);
  /** One screen render, read as Kino reads it. */
  const draw = async (over = {}) => {
    const lang = over.lang || "es";
    const tree = await plugin.screen(ctx(over));
    return checkScreenTree(tree, lang, undefined, { allowSeries: true, settings: manifest.settings, apiVersion: manifest.apiVersion });
  };
  /** One screenEvent as the person's tap, its answer checked as Kino checks it. */
  const send = async (name, over = {}) => {
    const answer = await kitScreenCall.run({ press: true, tick: false }, () => plugin.screenEvent(fakeScreenEvent(name, over)));
    const checked = answer === null ? { answer: null, dropped: [] } : checkScreenAnswer(answer, "es", { allowSeries: true, settings: manifest.settings, apiVersion: manifest.apiVersion });
    return { answer, ...checked };
  };
  return { plugin, draw, send, asked: a.asked };
}

const find = (n, pred, out = []) => {
  if (!n || typeof n !== "object") return out;
  if (pred(n)) out.push(n);
  for (const v of Object.values(n)) if (v && typeof v === "object") find(v, pred, out);
  return out;
};
// A per-size node also carries a copy per window class (`byClass`): count each key once.
const ofType = (tree, type) => [...new Map(find(tree, (n) => n.type === type).map((n) => [n.key, n])).values()];
const text = (tree) => JSON.stringify(tree);
const has = (tree, re) => re.test(text(tree)); // never put a whole tree in an assertion message
const state = (patch = {}) => ({ inputs: {}, ui: { hidden: {}, enabled: {}, open: {} }, ...patch });

test("the manifest declares the screen and the widget at the kit's latest apiVersion", () => {
  assert.equal(manifest.apiVersion, 37);
  assert.ok(manifest.capabilities.includes("screen") && manifest.capabilities.includes("homeWidget"));
  assert.deepEqual(manifest.screen, { label: "Internet Archive", icon: "movie", menuOpens: "screen", opensFrom: ["menu"] });
});

const IMMERSIVE = { caps: ["immersive"], insets: { top: 37, bottom: 24, left: 0, right: 0 } };
const TV = { device: "tv", size: { widthClass: "expanded", heightClass: "medium", orientation: "landscape" } };

test("before data arrives: skeletons; immersive (no bar) when Kino can, one merged bar when it cannot", async () => {
  const t = await setup();
  const plain = await t.draw();
  assert.deepEqual(plain.dropped, []);
  assert.ok(ofType(plain.tree, "skeleton").length > 3);
  assert.equal(plain.tree.appBar.mergeWithKinoBar, true, "no immersive cap: an ordinary compact bar");
  assert.ok(!plain.tree.immersive);
  assert.equal(ofType(plain.tree, "tabs").length, 0, "no tabs on a phone: the pill/menu is the navigation");
  const im = await t.draw(IMMERSIVE);
  assert.deepEqual(im.dropped, []);
  assert.equal(im.tree.immersive, true);
  assert.equal(im.tree.appBar, null, "immersive: no AppBar, Kino draws its own Close");
  assert.equal(find(im.tree, (n) => n.key === "cine").length, 1, "one Stack: the page, then the floating controls");
});

test("immersive: a pill with a menu and a search button float over the page, clear of Kino's Close and the insets", async () => {
  const t = await setup();
  const r = await t.draw(IMMERSIVE);
  const pill = find(r.tree, (n) => n.key === "menuPill")[0];
  assert.ok(pill && pill.onTap.event.name === "menu");
  assert.equal(pill.style.positioned.top.dp, 45, "37 dp of status bar + 8");
  const holder = find(r.tree, (n) => n.key === "searchHolder")[0];
  assert.equal(holder.style.positioned.right.dp, 56, "Kino's own Close keeps the corner");
  const menu = await t.send("menu", { state: state({ tab: "films" }) });
  assert.deepEqual(menu.dropped, []);
  const labels = JSON.stringify(menu.answer.menu);
  for (const word of ["Películas", "Animación", "Mi lista", "Ver todo", "Ajustes"]) assert.ok(labels.includes(word), word);
  assert.ok(menu.answer.menu.items.length <= 8);
});

test("on a TV the sections are tabs in a row on top", async () => {
  const t = await setup();
  const opened = await t.send("open");
  const r = await t.draw({ ...TV, state: state(opened.answer.state) });
  assert.deepEqual(r.dropped, []);
  assert.equal(ofType(r.tree, "tabs").length, 1);
  assert.equal(find(r.tree, (n) => n.key === "menuPill").length, 0);
});

test("open loads the first section: carousel, Top 10, rows, moods and Ver todo, no node dropped, es and en, phone, tablet and TV", async () => {
  const t = await setup();
  const opened = await t.send("open");
  assert.deepEqual(opened.dropped, []);
  assert.equal(opened.answer.state.tab, "films");
  assert.ok(JSON.stringify(opened.answer.state).length < 64 * 1024);
  for (const over of [{}, IMMERSIVE, TV, { size: { widthClass: "medium", heightClass: "medium", orientation: "portrait" } }]) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, state: state(opened.answer.state) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.equal(ofType(r.tree, "pageView").length, 1, "the carousel");
      assert.equal(ofType(r.tree, "titleRail").length, 4, "recent and three decades (the most watched is the Top 10)");
      assert.equal(ofType(r.tree, "titleRail").some((x) => x.items.some((i) => i.backdrop)), false);
      assert.equal(find(r.tree, (n) => n.key === "top10").length, 1);
      assert.equal(ofType(r.tree, "image").filter((n) => String(n.key).startsWith("topN-")).length, 10, "numbers 1 to 10, as data: pictures");
      assert.equal(find(r.tree, (n) => String(n.key).startsWith("mood-") && n.type === "col").length, 6);
    }
  }
  const es = await t.draw({ ...IMMERSIVE, state: state(opened.answer.state) });
  const en = await t.draw({ ...IMMERSIVE, lang: "en", state: state(opened.answer.state) });
  assert.ok(has(es.tree, /Ver ahora/) && has(es.tree, /Más info/) && has(es.tree, /MÁS VISTO #1/) && has(es.tree, /¿Qué te provoca\?/));
  assert.ok(has(en.tree, /Watch now/) && has(en.tree, /More info/) && has(en.tree, /MOST WATCHED #1/) && has(en.tree, /What are you in the mood for\?/));
  assert.ok(has(es.tree, /data:image\/png;base64,/), "the scrim and the numbers are data: pictures");
  // The carousel autoplays and its buttons play and open the title through the catalogue's own refs.
  assert.equal(find(es.tree, (n) => n.type === "pageView")[0].autoPlayMs, 6000);
  const watch = find(es.tree, (n) => n.key === "watch-film1-0")[0];
  assert.equal(watch.onTap.go.play.ref, "film1-0");
  assert.equal(find(es.tree, (n) => n.key === "info-film1-0")[0].onTap.go.title.ref, "film1-0");
  assert.ok(has(es.tree, /https:\/\/archive\.org\/services\/img\/film1-0/));
  // Top 10 and mosaics open a title / a filtered "Ver todo".
  assert.equal(find(es.tree, (n) => n.key === "top-film1-3")[0].onTap.go.title.ref, "film1-3");
});

test("a mood tile opens Ver todo filtered by that archive.org subject", async () => {
  const t = await setup();
  const r = await t.send("mood", { arg: "films|silent", state: state() });
  assert.deepEqual(r.dropped, []);
  assert.equal(r.answer.route.push, "all");
  assert.equal(r.answer.state.grid.topic, "silent");
  assert.ok(decodeURIComponent(t.asked.at(-1)).includes('subject:("silent")'));
  const view = await t.draw({ route: { name: "all", params: { tab: "films" } }, state: state(r.answer.state) });
  assert.deepEqual(view.dropped, []);
  assert.ok(has(view.tree, /Cine mudo/));
  const filtered = await t.send("filter", { arg: "decade", value: "1930", route: { name: "all", params: { tab: "films" } }, state: state(r.answer.state) });
  assert.ok(decodeURIComponent(t.asked.at(-1)).includes('subject:("silent")'), "the topic survives a filter change");
  assert.equal(filtered.answer.state.grid.topic, "silent");
});

test("changing tab loads that collection; Mi lista needs no network", async () => {
  const t = await setup();
  const cartoons = await t.send("tab", { value: "cartoons", state: state() });
  assert.deepEqual(cartoons.dropped, []);
  assert.equal(cartoons.answer.state.tab, "cartoons");
  const before = t.asked.length;
  const list = await t.send("tab", { value: "list", state: state() });
  assert.equal(t.asked.length, before, "no request for Mi lista");
  const r = await t.draw({ state: state(list.answer.state) });
  assert.deepEqual(r.dropped, []);
  assert.ok(has(r.tree, /Tu lista está vacía/), "/Tu lista está vacía/");
});

test("Mi lista: a title from the carousel is added, shows up as a row that opens the title, and is removed", async () => {
  const t = await setup();
  const opened = await t.send("open");
  const hero = opened.answer.state.data.hero;
  const added = await t.send("fav", { arg: hero[0][0], state: state(opened.answer.state) });
  assert.deepEqual(added.dropped, []);
  const shown = await t.draw({ state: state({ ...opened.answer.state, tab: "list" }) });
  assert.deepEqual(shown.dropped, []);
  const row = find(shown.tree, (n) => n.key === "fav-" + hero[0][0])[0];
  assert.ok(row, "the saved title is a row");
  assert.equal(row.onTap.go.title.ref, hero[0][0]);
  await t.send("unfav", { arg: hero[0][0], state: state({ ...opened.answer.state, tab: "list" }) });
  assert.ok(has((await t.draw({ state: state({ tab: "list" }) })).tree, /Tu lista está vacía/), "/Tu lista está vacía/");
});

test("search shows results from the same archive.org search `search` uses, in a titleGrid", async () => {
  const t = await setup();
  const done = await t.send("search", { arg: "metropolis", state: state() });
  assert.deepEqual(done.dropped, []);
  assert.ok(done.answer.state.found.length > 0);
  const r = await t.draw({ state: state({ ...done.answer.state, searching: true }) });
  assert.deepEqual(r.dropped, []);
  assert.ok(ofType(r.tree, "titleGrid").length === 1, "results in a titleGrid");
  assert.ok(r.tree.onBack, "Back closes the search first");
  const closed = await t.send("searchClosed");
  assert.equal(closed.answer.state.searching, false);
});

test("the Ver todo route filters, sorts and loads more", async () => {
  const t = await setup();
  const all = await t.send("all", { arg: "cartoons", state: state() });
  assert.deepEqual(all.dropped, []);
  assert.equal(all.answer.route.push, "all");
  assert.deepEqual(all.answer.route.params, { tab: "cartoons" });
  const route = { name: "all", params: { tab: "cartoons" } };
  const r = await t.draw({ route, state: state(all.answer.state) });
  assert.deepEqual(r.dropped, []);
  assert.equal(ofType(r.tree, "chips").length, 2, "sort and decade");
  assert.equal(ofType(r.tree, "titleGrid").length, 1);
  const asked0 = t.asked.length;
  const decade = await t.send("filter", { arg: "decade", value: "1940", route, state: state(all.answer.state) });
  assert.equal(decade.answer.state.grid.decade, "1940");
  assert.match(t.asked.at(-1), /year%3A%5B1940%20TO%201949%5D/);
  const sorted = await t.send("filter", { arg: "sort", value: "title", route, state: state(all.answer.state) });
  assert.match(decodeURIComponent(t.asked.at(-1)), /titleSorter asc/);
  const more = await t.send("more", { route, state: state(all.answer.state) });
  assert.equal(more.answer.state.grid.page, 2);
  assert.ok(more.answer.state.grid.items.length > all.answer.state.grid.items.length);
  assert.ok(t.asked.length > asked0);
  assert.deepEqual([sorted.dropped, more.dropped], [[], []]);
});

test("settings route draws Kino's settings form", async () => {
  const t = await setup();
  const go = await t.send("openSettings");
  assert.equal(go.answer.route.push, "settings");
  const r = await t.draw({ route: { name: "settings", params: {} } });
  assert.deepEqual(r.dropped, []);
  assert.equal(ofType(r.tree, "settings").length, 1);
});

test("the person's own addresses become the tab Mis direcciones", async () => {
  const t = await setup({}, { url1: "https://archive.org/details/feature_films", cat1: "Mi fila" });
  const opened = await t.send("tab", { value: "mine", state: state() });
  assert.deepEqual(opened.dropped, []);
  const r = await t.draw({ state: state(opened.answer.state), device: "tv" });
  assert.deepEqual(r.dropped, []);
  assert.ok(has(r.tree, /Mis direcciones/), "/Mis direcciones/");
  assert.equal(ofType(r.tree, "titleRail").length, 1);
});

test("when archive.org is down the screen says so kindly and offers Reintentar, which tries again", async () => {
  const t = await setup({ down: true });
  const failed = await t.send("open");
  assert.equal(failed.answer.state.error, true);
  const r = await t.draw({ state: state(failed.answer.state) });
  assert.deepEqual(r.dropped, []);
  assert.ok(has(r.tree, /Reintentar/), "/Reintentar/");
  assert.ok(find(r.tree, (n) => n.key === "tabErrorRetry")[0].onTap.event.name === "retry");
  const retried = await t.send("retry", { state: state(failed.answer.state) });
  assert.equal(retried.answer.state.error, true, "still down: the error stays, nothing crashes");
  // search fails kindly too
  const s = await t.send("search", { arg: "metropolis", state: state() });
  assert.equal(s.answer.state.searchError, true);
  const sr = await t.draw({ state: state({ ...s.answer.state, searching: true }) });
  assert.deepEqual(sr.dropped, []);
  assert.ok(has(sr.tree, /Reintentar/), "/Reintentar/");
});

test("every list asks archive.org only for items with a playable video, so Ver ahora never lands on a video-less item", async () => {
  const t = await setup();
  const opened = await t.send("open");
  await t.send("all", { arg: "cartoons", state: state() });
  await t.send("search", { arg: "metropolis", state: state() });
  await t.plugin.widget();
  const queries = t.asked.map((u) => new URL(u).searchParams.get("q"));
  assert.ok(queries.length >= 8);
  for (const q of queries) assert.ok(q.includes('format:("h.264" OR "MPEG4" OR "512Kb MPEG4" OR "h.264 HD" OR "WebM")') && q.includes("mediatype:(movies)"), q);
  // and the rows are poster cards (small on a phone), with no wide backdrop in their items
  const r = await t.draw({ state: state(opened.answer.state) });
  for (const row of ofType(r.tree, "titleRail")) assert.ok(row.items.every((i) => !i.backdrop));
});

test("widget gives Kino's home-screen widget six titles", async () => {
  const t = await setup();
  const w = await t.plugin.widget();
  assert.equal(w.title, "Internet Archive");
  assert.equal(w.items.length, 6);
  assert.ok(w.items.every((i) => i.ref && i.kind === "movie" && i.image.startsWith("https://archive.org/")));
});

test("the home-screen invitation: once on a phone, never on a TV, yes pins, no only closes", async () => {
  const t = await setup();
  const opened = await t.send("open", { state: state() });
  const st = state(opened.answer.state);
  const phone = await t.draw({ state: st });
  assert.deepEqual(phone.dropped, []);
  assert.equal(find(phone.tree, (n) => n.key === "pin").length, 1, "the card shows once");
  assert.ok(has(phone.tree, /Agrega Internet Archive a tu pantalla de inicio/));
  const order = JSON.stringify(phone.tree);
  assert.ok(order.indexOf('"key":"pin"') < order.indexOf('"key":"homeRows"') && order.indexOf('"key":"pin"') < order.search(/"key":"hero/), "the card comes before the carousel and the rows");
  assert.equal(find((await t.draw({ state: st, device: "tv" })).tree, (n) => n.key === "pin").length, 0, "never on a TV");
  const yes = await t.send("pinYes", { state: st });
  assert.deepEqual(yes.dropped, []);
  assert.equal(yes.answer.go.addShortcut, true);
  assert.ok(yes.answer.state);
  assert.equal(find((await t.draw({ state: st })).tree, (n) => n.key === "pin").length, 0, "asked: no card");

  const t2 = await setup();
  const no = await t2.send("pinNo", { state: st });
  assert.deepEqual(no.dropped, []);
  assert.ok(no.answer.state && !no.answer.go);
  assert.equal(find((await t2.draw({ state: st })).tree, (n) => n.key === "pin").length, 0, "asked: no card");
});
