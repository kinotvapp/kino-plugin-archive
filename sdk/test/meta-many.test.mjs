// metaMany (contract.json output.meta.many, TitleMetaOutput.parseMany in the app; Kino 1.2.0): the optional export beside meta that answers
// about many titles in one call, as the phone's Home asks, and the width mark its poster and backdrop may carry. Additive: no apiVersion.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOutput, contract, imageVerdict, metaAnswer, metaManyAnswer, requiredExports, sizedImageVerdict, validateManifest } from "../contract.mjs";
import { metaManyArg } from "../run.mjs";
import { validate } from "../validate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RUN = join(here, "..", "run.mjs");
const M = contract.output.meta.many;
const BASE = { id: "cat", name: "Cat", version: "1.0.0", apiVersion: 8, entry: "plugin.js", hosts: ["img.example.org"], capabilities: ["meta"], catalogOnly: true };
const META = "export async function meta(){ return null }\n";
const IMG = "https://img.example.org/p_{width}.jpg";

/** [fn] of a plugin folder whose entry is [script]; the folder goes afterwards. */
async function withPlugin(script, fn) {
  const dir = mkdtempSync(join(tmpdir(), "kino-meta-many-"));
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(BASE));
    writeFileSync(join(dir, "plugin.js"), script);
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the contract carries the export: additive from Kino 1.2.0, optional with meta, never required at install", () => {
  assert.equal(contract.additiveFromApp[`export.${M.export}`], M.fromApp);
  assert.deepEqual(contract.capabilities.optionalExports.meta, [M.export]);
  assert.ok(!requiredExports(["meta"]).includes(M.export));
  assert.equal(M.maxTitles, 25);
  assert.equal(contract.timeoutsMs[M.export], 10000);
  assert.deepEqual(M.widths, [...M.widths].sort((a, b) => a - b));
  assert.ok(M.widths.includes(M.unknownWidth));
});

test("every shared vector keeps exactly what the app keeps", (t) => {
  // The vectors the app's TitleMetaVectorsTest checks too. Absent in a published plugin repo.
  const file = join(here, "..", "..", "..", "docs", "plugins", "fixtures", "meta", "vectors.json");
  if (!existsSync(file)) return t.skip("no shared meta vectors around this kit");
  const { many } = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(many.length >= 8);
  for (const v of many) {
    if (v.expected === null) assert.throws(() => metaManyAnswer(v.answer, v.titles, v.servers), /must answer a list/, v.name);
    else assert.deepEqual(metaManyAnswer(v.answer, v.titles, v.servers).value, v.expected, v.name);
  }
});

test("the width mark: judged as the picture will be asked for, kept as it came, and an error anywhere else", () => {
  assert.deepEqual(sizedImageVerdict(` ${IMG} `), { url: IMG, why: "a public name; Kino puts the width" });
  assert.equal(sizedImageVerdict("https://img.example.org/p.jpg").url, "https://img.example.org/p.jpg");
  assert.equal(sizedImageVerdict("https://nas.local/p_{width}.jpg").why, "nas.local is a local name (.local): never the home network");
  assert.equal(sizedImageVerdict("https://{width}.example.org/p.jpg").why, "{width} in the server's name");
  assert.deepEqual(imageVerdict(IMG), { url: "", why: "{width} is only for the poster and the backdrop of metaMany" });
  assert.equal(metaAnswer({ overview: "O", poster: IMG }).value.poster, "");
  // Any other answer: a card, for one.
  const { manifest } = validateManifest(JSON.stringify({ ...BASE, catalogOnly: undefined, capabilities: ["search", "resolve"] }));
  assert.equal(checkOutput("search", [{ id: "a", title: "A", ref: "a", kind: "movie", poster: IMG }], manifest).value.items[0].poster, "");
});

test("what is dropped is said by title, and what is not read, once", () => {
  const { drops } = metaManyAnswer([{ overview: "O", cast: [{ name: "Ana" }] }, "x", { overview: "O", cast: [], backdrop: "http://nas/b.jpg" }], 3);
  assert.deepEqual(drops, [
    "metaMany: #1 is not an object",
    'metaMany: #2 backdrop dropped: http to "nas", a name without a dot: a device on the home network',
    "metaMany: cast is not read here (Kino asks meta for it): leave it out",
  ]);
});

test("metaManyArg builds the app's query: a title for each id, its type after it", () => {
  const env = { KINO_LANG: "es" };
  assert.deepEqual(metaManyArg(["tt0133093", "tt0944947", "series", "tmdb:603", "lang=en"], env), {
    titles: [{ type: "movie", ids: { imdb: "tt0133093" } }, { type: "series", ids: { imdb: "tt0944947" } }, { type: "movie", ids: { tmdb: 603 } }], lang: "en",
  });
  const whole = { titles: [{ type: "movie", ids: { imdb: "tt0133093", tmdb: 603 } }], lang: "es" };
  assert.deepEqual(metaManyArg([JSON.stringify(whole)], env), whole);
  for (const bad of [[], ["kitsu:1376"], ['{"titles":[]}'], ['{"titles":[{"type":"tv","ids":{"tmdb":1}}]}'], Array(M.maxTitles + 1).fill("tt0133093")]) {
    assert.throws(() => metaManyArg(bad, env), /asked about 1 to 25 titles/, JSON.stringify(bad).slice(0, 60));
  }
});

test("run.mjs and validate.mjs call it and say what Kino keeps; an answer of another length is an error", async () => {
  const good = `${META}export async function metaMany({ titles, lang }){ return titles.map((t, i) => (i ? null : { overview: t.ids.imdb + lang, poster: "${IMG}" })) }\n`;
  await withPlugin(good, async (dir) => {
    const r = spawnSync(process.execPath, [RUN, dir, "metaMany", "tt0133093", "tt0944947", "series", "lang=es"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const kept = JSON.parse(r.stdout);
    assert.deepEqual([kept[0].overview, kept[0].poster, kept[1]], ["tt0133093es", IMG, null]);
    assert.match(r.stderr, /Kino keeps 1 of 2 titles/);
    const v = await validate(dir, { run: "metaMany", args: ["tt0133093", "tt0944947"] });
    assert.deepEqual(v.problems, []);
    assert.ok(v.notes.some((n) => n.startsWith("metaMany: Kino keeps 1 of 2 titles")), JSON.stringify(v.notes));
  });
  await withPlugin(`${META}export async function metaMany(){ return [] }\n`, async (dir) => {
    const r = spawnSync(process.execPath, [RUN, dir, "metaMany", "tt0133093"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /metaMany must answer a list of 1/);
    const v = await validate(dir, { run: "metaMany", args: ["tt0133093"] });
    assert.ok(v.problems.some((p) => p.includes("metaMany must answer a list of 1")), JSON.stringify(v.problems));
  });
  await withPlugin(META, async (dir) => {
    const r = spawnSync(process.execPath, [RUN, dir, "metaMany", "tt0133093"], { encoding: "utf8" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /does not export metaMany\(\)/);
  });
});
