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
    const tag = q.includes("title:(") ? "found" : q.includes("year:[") ? "dec" : "film";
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

test("before data arrives the screen draws skeletons inside one merged bar and a TabBar", async () => {
  const t = await setup();
  const r = await t.draw();
  assert.deepEqual(r.dropped, []);
  assert.ok(ofType(r.tree, "tabs").length === 1, "a TabBar");
  assert.ok(ofType(r.tree, "skeleton").length > 3);
  assert.equal(r.tree.appBar.mergeWithKinoBar, true);
});

test("open loads the first tab: carousel, rails, Ver todo, no node dropped, in both languages and on phone, tablet and TV", async () => {
  const t = await setup();
  const opened = await t.send("open");
  assert.deepEqual(opened.dropped, []);
  assert.equal(opened.answer.state.tab, "films");
  assert.ok(JSON.stringify(opened.answer.state).length < 64 * 1024);
  for (const over of [{ device: "phone" }, { device: "tv", size: { widthClass: "expanded", heightClass: "medium", orientation: "landscape" } }, { size: { widthClass: "medium", heightClass: "medium", orientation: "portrait" } }]) {
    for (const lang of ["es", "en"]) {
      const r = await t.draw({ ...over, lang, state: state(opened.answer.state) });
      assert.deepEqual(r.dropped, [], `${JSON.stringify(over)} ${lang}`);
      assert.equal(ofType(r.tree, "tabs").length, 1);
      assert.ok(ofType(r.tree, "pageView").length === 1 || ofType(r.tree, "heroCard").length >= 1, "carousel");
      assert.ok(ofType(r.tree, "heroCard").length >= 2);
      assert.equal(ofType(r.tree, "titleRail").length, 5, "top, new and three decades");
    }
  }
  const es = await t.draw({ state: state(opened.answer.state) });
  const en = await t.draw({ lang: "en", state: state(opened.answer.state) });
  assert.ok(has(es.tree, /Ver ahora/), "/Ver ahora/");
  assert.ok(has(en.tree, /Watch now/), "/Watch now/");
  // The carousel autoplays and its buttons play and open the title through the catalogue's own refs.
  assert.equal(find(es.tree, (n) => n.type === "pageView")[0].autoPlayMs, 6000);
  const watch = find(es.tree, (n) => n.key === "watch-film1-0")[0];
  assert.equal(watch.onTap.go.play.ref, "film1-0");
  assert.equal(find(es.tree, (n) => n.key === "info-film1-0")[0].onTap.go.title.ref, "film1-0");
  assert.ok(has(es.tree, /https:\/\/archive\.org\/services\/img\/film1-0/));
});

test("changing tab loads that collection; Mi lista needs no network", async () => {
  const t = await setup();
  const tv = await t.send("tab", { value: "tv", state: state() });
  assert.deepEqual(tv.dropped, []);
  assert.equal(tv.answer.state.tab, "tv");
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
  const all = await t.send("all", { arg: "tv", state: state() });
  assert.deepEqual(all.dropped, []);
  assert.equal(all.answer.route.push, "all");
  assert.deepEqual(all.answer.route.params, { tab: "tv" });
  const route = { name: "all", params: { tab: "tv" } };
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
  await t.send("all", { arg: "tv", state: state() });
  await t.send("search", { arg: "metropolis", state: state() });
  await t.plugin.widget();
  const queries = t.asked.map((u) => new URL(u).searchParams.get("q"));
  assert.ok(queries.length >= 9);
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
