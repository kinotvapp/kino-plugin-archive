// node --test plugins/sdk/test/home-sections.test.mjs   (Node 18+)
// The sections and covers of the phone's Home (apiVersion 44, capability "homeSections"): the kit reads the manifest's list as the
// app does (home-section-cases.json, run by PluginManifestHomeSectionsTest too) and an answer's tree under a section's limits (the
// shared cases of kind "homeSection" are in screen-cases.json, run by screen.test.mjs). `run.mjs homeSection` prints it, and the
// guide's whole plugin runs as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contract, parseHomeSections, requiredExports, validateManifest, validateManifestWithoutEnhancements } from "../contract.mjs";
import { approxHeight, eventNames, homeSectionContext, unheard } from "../home-section.mjs";
import { createKino } from "../kino-shim.mjs";
import { callScreen } from "../run.mjs";
import { loadPlugin } from "../sandbox.mjs";
import { checkHomeSection, checkScreenAnswer } from "../screen.mjs";
import { consentLines, homeSectionsWarnings, validate } from "../validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CASES = JSON.parse(readFileSync(join(HERE, "home-section-cases.json"), "utf8"));
const H = contract.homeSections;
const NEEDS_KINO_REPO = "needs files of the Kino repo that this template does not have";
const DOCS = join(HERE, "..", "..", "..", "docs", "plugins");
const doc = (file) => readFileSync(join(DOCS, file), "utf8");

/** The base manifest with [set] merged over it; null removes a key. */
function manifest(set = {}) {
  const m = { ...CASES.base };
  for (const [k, v] of Object.entries(set)) { if (v === null) delete m[k]; else m[k] = v; }
  return m;
}

test("home-section-cases.json: the kit reads every manifest as the app does", () => {
  for (const c of CASES.cases) {
    const raw = manifest(c.set);
    const r = validateManifest(JSON.stringify(raw));
    if (c.sections) {
      assert.equal(r.ok, true, `${c.name}: ${r.field}: ${r.message}`);
      const whole = (s) => ({ titleEn: "", icon: "", cover: false, header: true, ownTheme: false, ...s });
      assert.deepEqual(r.manifest.homeSections ?? [], c.sections.map(whole), c.name);
      assert.deepEqual(r.manifest.enhancementsDropped, c.dropped ?? [], c.name);
      if (r.manifest.capabilities.includes(H.capability)) assert.deepEqual(homeSectionsWarnings(raw, r.manifest), c.leftOut ?? [], c.name);
    } else {
      assert.equal(r.ok, false, c.name);
      assert.equal(r.field, c.field, c.name);
      if (c.message) assert.equal(r.message, H.manifest[c.message], c.name);
    }
  }
});

test("homeSection is required and homeSectionEvent is not; no line on the consent sheet, and an older Kino never sees any of it", () => {
  const m = validateManifest(JSON.stringify(manifest())).manifest;
  assert.deepEqual(requiredExports(m.capabilities, m.settings, m), [H.exports.render]);
  assert.deepEqual(contract.capabilities.optionalExports[H.capability], [H.exports.event]);
  assert.ok(!contract.capabilities.needsApproval.includes(H.capability));
  assert.deepEqual(consentLines(m), []);
  // enhancements: the block goes when the script lacks homeSection, and an older Kino reads the plugin as it always did.
  const old = JSON.stringify(manifest({ apiVersion: 22, capabilities: ["search", "resolve"], homeSections: null, enhancements: { 44: { capabilities: [H.capability], homeSections: CASES.base.homeSections } } }));
  assert.deepEqual(validateManifest(old, { exports: ["search", "resolve"] }).manifest.enhancementsDropped, ["enhancements.44: needs the exports homeSection"]);
  assert.equal(validateManifest(old, { exports: ["search", "resolve", H.exports.render] }).manifest.homeSections.length, 1);
  assert.equal(validateManifestWithoutEnhancements(old).manifest.homeSections, undefined);
});

test("a list below apiVersion 44 is said, with where to put it", () => {
  const raw = manifest({ apiVersion: 22, capabilities: ["search", "resolve"] });
  const [line, ...rest] = homeSectionsWarnings(raw, validateManifest(JSON.stringify(raw)).manifest);
  assert.deepEqual(rest, []);
  assert.match(line, /needs apiVersion 44 \(Kino 1\.2\.0\): at apiVersion 22 Kino ignores it.*"enhancements": \{ "44"/);
  assert.deepEqual(homeSectionsWarnings({}, validateManifest(JSON.stringify(manifest({ capabilities: ["subtitles"], homeSections: null }))).manifest), []);
});

test("the tabs, the ids and the numbers are the contract's", () => {
  assert.deepEqual(H.manifest.tabs, ["foryou", "movies", "series", "anime", "manga", "doramas", "kids"]);
  assert.ok(H.manifest.badTabs.endsWith(H.manifest.tabs.join(", ")));
  assert.match(H.manifest.badList, new RegExp(`1 to ${H.limits.maxPerPlugin} `));
  // The longest piece id, "plugin.<plugin>.<section>", is what the person's arrangement takes: 64 characters.
  assert.equal(`plugin.${"a".repeat(40)}.${"b".repeat(16)}`.length, 64);
  assert.equal(parseHomeSections([{ id: "b".repeat(16), title: "T", tabs: ["movies"] }], [H.capability]).sections.length, 1);
});

test("an answer of 200000 characters is read, one more is not; a flood of problems is ten lines and a count", () => {
  const answer = (text) => ({ root: { type: "Text", text } });
  const room = H.limits.maxAnswerChars - JSON.stringify(answer("")).length;
  assert.deepEqual(checkHomeSection(answer("x".repeat(room))).dropped, []);
  assert.deepEqual(checkHomeSection(answer("x".repeat(room + 1))), { section: null, dropped: ["homeSection: the answer is over 200000 characters, the whole section invalid"] });
  const videos = Array.from({ length: 25 }, (_, i) => ({ type: "video", key: `v${i}`, source: { ref: "r" } }));
  const r = checkHomeSection({ root: { type: "Column", children: [...videos, { type: "Text", text: "a" }] } });
  assert.equal(r.section.root.children.length, 1);
  assert.deepEqual(r.dropped, [...Array(10).fill("screen: video is not available in a Home section, dropped"), "homeSection: 15 more problems not logged"]);
});

/** [run] in a folder holding a plugin of [json] and [js]. */
async function inPlugin(json, js, run) {
  const dir = mkdtempSync(join(tmpdir(), "kino-home-"));
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(json));
    writeFileSync(join(dir, "plugin.js"), js);
    return await run(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const DEMO = manifest({ capabilities: ["screen", "homeSections"], screen: { label: "Demo" }, homeSections: [
  { id: "top", title: "Top", tabs: ["movies", "series"] }, { id: "tall", title: "Alta", tabs: ["movies"] },
  { id: "bad", title: "Mala", tabs: ["movies"] }, { id: "hero", kind: "cover", title: "Portada", tabs: ["movies"] },
] });
const DEMO_JS = `
export async function screen() { return { type: "Text", text: "a" }; }
export async function screenEvent() { return null; }
export async function homeSection(c) {
  if (c.id === "hero") return null;
  if (c.id === "bad") return { root: { type: "Scaffold", body: { type: "Text", text: "a" } } };
  if (c.id === "tall") return { root: { type: "Column", children: [1, 2, 3, 4].map((n) => ({ type: "Image", url: "https://img.example.com/" + n + ".jpg", height: 200 })) } };
  return { ttlMinutes: 5, root: { type: "Column", children: [{ type: "video", key: "v", source: { ref: "r" } }, { type: "ElevatedButton", labelText: JSON.stringify(c), onPressed: "more" }] } };
}`;

test("run.mjs homeSection: the context Kino hands, the tree it keeps, what it dropped and why, and about how tall", () => inPlugin(DEMO, DEMO_JS, (dir) => {
  const run = (...args) => { const r = spawnSync(process.execPath, [join(HERE, "..", "run.mjs"), dir, ...args], { encoding: "utf8" }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const top = run("homeSection", "top", "--tab", "series", "--light", "--lang", "en", "--state", '{"when":"week"}');
  assert.equal(top.code, 0, top.err);
  assert.match(top.err, /· dropped: homeSection: ttlMinutes 5 is below 15, raised to 15/);
  assert.match(top.err, /· dropped: screen: video is not available in a Home section, dropped/);
  assert.match(top.err, /! the tree sends "more" and plugin\.js does not export homeSectionEvent\(\): nothing happens/);
  assert.match(top.err, /· good for 15 min/);
  assert.match(top.err, /· about 48 dp tall on a phone 400 dp wide: Kino cuts a section at 640 dp/);
  const printed = JSON.parse(top.out);
  assert.equal(printed.ttlMinutes, 15);
  const context = JSON.parse(printed.root.children[0].label);
  assert.deepEqual(Object.keys(context), H.requestFields);
  assert.deepEqual({ ...context, state: context.state.when, size: context.size.widthClass }, { id: "top", tab: "series", state: "week", lang: "en", light: true, size: "compact", device: "phone" });
  // The first tab of the section when none is said; a cover that has nothing today is Kino's own; a tall one is cut.
  const none = run("homeSection", "hero");
  assert.deepEqual([none.code, none.out], [0, "null\n"]);
  assert.match(none.err, /null: nothing in "movies" today, Kino's own cover is there/);
  assert.match(run("homeSection", "tall").err, /! about 800 dp tall .* Kino cuts a section at 640 dp, with a way to your own screen/);
  const bad = run("homeSection", "bad");
  assert.deepEqual([bad.code, bad.out], [1, ""]);
  assert.match(bad.err, /✗ the whole section is invalid: the section is not there, and after 3 failures in a row Kino leaves it alone for 24 h/);
  // The command's own faults: exit 2, and what it could have been.
  for (const [args, why] of [[[], /needs the id of a section: top, tall, bad, hero/], [["nope"], /declares no home section "nope"/], [["hero", "--tab", "series"], /"hero" is not for the tab "series": movies/], [["top", "--tab", "sports"], /--tab takes foryou, movies/]]) {
    const r = run("homeSection", ...args);
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, why);
  }
}));

test("a homeSection that takes too long is a failure, and one it does not export refuses the install", async () => {
  await assert.rejects(callScreen({ homeSection: () => new Promise(() => {}) }, "homeSection", { context: {} }, 5, "counts a failure"), /homeSection did not answer within 0\.005 s: Kino stops waiting and counts a failure/);
  assert.equal(H.limits.callTimeoutMs, 8000);
  await inPlugin(DEMO, "export async function screen() {}\nexport async function screenEvent() {}", async (dir) => {
    assert.ok((await validate(dir)).problems.some((p) => p.includes("the plugin doesn't export homeSection")));
  });
  await inPlugin(DEMO, DEMO_JS, async (dir) => {
    const r = await validate(dir);
    assert.deepEqual(r.problems, []);
    assert.ok(r.notes.some((n) => n.includes("homeSection top --tab movies") && n.includes("hero (a cover)")));
    assert.ok(r.notes.some((n) => n.startsWith("the plugin doesn't export homeSectionEvent")));
  });
});

test("what the Home does not do is said: a go kept for the plugin's own screen, a long press, a QR's end", () => {
  const { section, dropped } = checkHomeSection({ root: { type: "Column", children: [
    { type: "ElevatedButton", labelText: "Tema", onPressed: { go: { addShortcut: true } } },
    { type: "Card", onTap: "more", onLongPress: "hold", children: [{ type: "Text", text: "a" }] },
    { type: "QrImage", value: "https://example.com", expiresInMs: 60000, onExpire: "renew" },
  ] } });
  assert.deepEqual(dropped, []);
  assert.deepEqual(unheard(section.root), ["go.addShortcut", "onLongPress", "onExpire"]);
  assert.deepEqual(eventNames(section.root), ["more"]);
  for (const g of H.goOnlyFromScreen) assert.ok(contract.manifest.screen.goShapes.includes(g), g);
});

test("about how tall: the sizes a plugin declares count exactly, a text by its lines, and hidden nodes not at all", () => {
  const tall = (root) => approxHeight(checkHomeSection({ root }).section.root);
  const image = (style) => ({ type: "Image", url: "https://img.example.com/1.jpg", ...style });
  assert.equal(tall({ type: "Column", gap: 8, padding: 16, children: [image({ height: 96 }), image({ width: 120, aspect: "2:3" }), { type: "Text", text: "a", visible: false }] }), 16 + 96 + 8 + 180 + 16);
  assert.equal(tall({ type: "Row", gap: 12, children: [image({ width: 64, aspect: "2:3" }), { type: "Text", text: "Uno", style: "h4", flex: 1 }] }), 96);
  assert.equal(tall({ type: "Text", text: "a\nb\nc" }), 57);
  assert.equal(tall({ type: "Text", text: "palabra ".repeat(100), maxLines: 3 }), 57);
  assert.equal(tall({ type: "heroCard", title: "T", height: 480 }), 480);
  assert.equal(tall({ type: "GridView", columns: 2, gap: 8, children: [1, 2, 3].map(() => image({ height: 120 })) }), 248);
  assert.equal(tall({ type: "Row", wrap: true, children: [6, 6, 12].map((span) => image({ height: 120, span })) }), 240);
});

test("the guide's whole plugin runs as written, and says the contract's numbers", { skip: NEEDS_KINO_REPO }, async () => {
  const guide = doc("README.md").split("### Home sections and covers (`homeSections`, apiVersion 44)")[1].split("\n### ")[0];
  const [json] = guide.match(/(?<=```json\n)[\s\S]*?(?=```)/), [js] = guide.match(/(?<=```js\n)[\s\S]*?(?=```)/);
  const m = validateManifest(json);
  assert.equal(m.ok, true, m.message);
  const title = (n, kind) => ({ tmdb: n, kind, title: `Título ${n}`, tagline: "Una frase", poster: `https://img.example.com/${n}.jpg`, backdrop: `https://img.example.com/b${n}.jpg` });
  let empty = false;
  const asked = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    asked.push(u.pathname + u.search);
    const list = empty ? [] : u.pathname === "/premiere" ? [title(1, "movie")] : Array.from({ length: 12 }, (_, i) => title(i + 1, u.searchParams.get("kind")));
    return new Response(JSON.stringify(list), { status: 200, headers: { "content-type": "application/json" } });
  };
  await inPlugin(JSON.parse(json), js, async (dir) => {
    const { kino } = createKino(m.manifest, { fetchImpl });
    const { plugin } = await loadPlugin(join(dir, "plugin.js"), kino);
    const show = async (id, opts) => {
      const r = checkHomeSection(await plugin.homeSection(homeSectionContext(m.manifest, id, opts)));
      assert.deepEqual(r.dropped, [], id);
      return r.section;
    };
    const top = await show("top", { tab: "series" });
    assert.equal(top.ttlMinutes, 180);
    assert.equal(top.root.children[1].children[0].children.length, 10);
    assert.deepEqual(unheard(top.root), []);
    assert.deepEqual(eventNames(top.root), ["filter"]);
    assert.ok(approxHeight(top.root) < H.limits.maxHeightDp);
    // The filter: its event changes the state, and the next tree is asked with it.
    const answer = checkScreenAnswer(await plugin.homeSectionEvent({ id: "top", tab: "series", name: "filter", value: "week" }));
    assert.deepEqual([answer.dropped, answer.answer.state], [[], { when: "week" }]);
    await show("top", { state: answer.answer.state });
    assert.deepEqual(asked, ["/top?kind=series&when=today&lang=es", "/top?kind=movie&when=week&lang=es"]);
    const cover = await show("premiere");
    assert.equal(cover.root.type, "heroCard");
    assert.ok(approxHeight(cover.root) <= H.limits.coverMaxHeightDp);
    empty = true;
    assert.deepEqual([await show("top"), await show("premiere")], [null, null]);
  });
  const L = H.limits, number = (n) => n.toLocaleString("en-US");
  for (const needle of [
    `${L.maxNodes} nodes, ${L.maxDepth} levels`, `| ${L.maxRowTitles} |`, `| ${L.maxImages} |`, `| ${L.maxAnimated} |`, `${number(L.maxAnswerChars)} characters`, `${L.callTimeoutMs / 1000} s a call`,
    `${L.maxHeightDp} dp, a cover ${L.coverMaxHeightDp}`, `${L.minTtlMinutes} to ${L.maxTtlMinutes} minutes; ${L.defaultTtlMinutes}`, `1 to ${L.maxPerPlugin} entries`, `After ${L.failuresToRest} failures`, `${L.restMs / 3600000} hours`,
    `{ ${H.requestFields.join(", ")} }`, "`permission_denied`", ...[...H.manifest.tabs, ...H.eventAdds, ...H.eventAnswerIgnored, ...H.goOnlyFromScreen].map((t) => `\`${t}\``),
  ]) assert.ok(guide.includes(needle), `the guide lacks ${needle}`);
  // ui.md's tree is a section as it is, and the typings name what the calls get and answer.
  const [tree] = doc("ui.md").split('<a id="home-sections"></a>')[1].match(/(?<=```json\n)[\s\S]*?(?=```)/);
  assert.deepEqual(checkHomeSection({ root: JSON.parse(tree) }).dropped, []);
  const dts = doc("kino.d.ts");
  const context = dts.split("interface KinoHomeSectionContext {")[1].split("\n}")[0];
  for (const f of H.requestFields) assert.match(context, new RegExp(`\\b${f}: `));
  assert.deepEqual([...dts.split("type KinoHomeSectionEvent =")[1].split("\n")[0].matchAll(/(\w+): /g)].map((x) => x[1]), H.eventAdds);
  for (const f of ["homeSection?(", "homeSectionEvent?(", `type KinoHomeTab = ${H.manifest.tabs.map((t) => `"${t}"`).join(" | ")};`, `${L.maxNodes}\n * nodes, ${L.maxDepth} levels, ${L.maxRowTitles} titles in a rail or grid, ${L.maxImages} pictures, ${L.maxAnimated} animating nodes`]) assert.ok(dts.includes(f), `kino.d.ts lacks ${f}`);
});
