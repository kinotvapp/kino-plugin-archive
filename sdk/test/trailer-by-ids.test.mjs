// The manifest's "trailerByIds" (contract.json manifest.trailerByIds, ManifestParser.TRAILER_BY_IDS): the plugin's trailer export
// also answers for titles other plugins listed, by the ids it names. Additive (every apiVersion) and never a refusal: what the app
// leaves out is warned here. PluginContractParityTest reads the same values through the app's parser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contract, validateManifest } from "../contract.mjs";
import { consentLines, trailerByIdsNote, validate } from "../validate.mjs";

const T = contract.manifest.trailerByIds;
const BAD = `trailerByIds: ${T.badMessage}`;
const base = { id: "trail", name: "Trail", version: "1.0.0", apiVersion: 39, entry: "plugin.js", hosts: ["archive.org"], capabilities: ["search", "resolve"] };
const TRAILER = { enhancements: { "40": { capabilities: ["trailer"] } } };

test("the contract carries the field: additive from Kino 1.2.0, its two ids, the time all the asked plugins share", () => {
  assert.equal(contract.additiveFromApp["manifest.trailerByIds"], "1.2.0");
  assert.deepEqual(T.values, ["imdb", "tmdb"]);
  assert.equal(T.requires, contract.output.trailer.capability);
  assert.equal(T.totalMs, 8000);
  // Valid at every apiVersion, so no enhancement block carries it.
  assert.ok(!contract.manifest.enhancements.fields.includes("trailerByIds"));
});

test("validateManifest reads the ids it knows, in order and once, at every apiVersion, and refuses nothing", () => {
  const read = (trailerByIds, apiVersion = 39) => {
    const r = validateManifest(JSON.stringify({ ...base, ...TRAILER, apiVersion, trailerByIds }));
    assert.equal(r.ok, true, `${r.field}: ${r.message}`);
    return r.manifest.trailerByIds;
  };
  for (const api of [1, 14, 39, contract.apiVersion]) assert.deepEqual(read(["tmdb", "imdb", "tmdb"], api), ["imdb", "tmdb"], `apiVersion ${api}`);
  assert.deepEqual(read(["imdb", "anilist", 5]), ["imdb"]);
  for (const nothing of [undefined, null, [], ["anilist"], "imdb", true, { imdb: true }]) assert.deepEqual(read(nothing), [], JSON.stringify(nothing));
});

test("an enhancement keeps the field beside the trailer it brings, and can't carry it itself", () => {
  const { manifest } = validateManifest(JSON.stringify({ ...base, ...TRAILER, trailerByIds: ["imdb"] }));
  assert.ok(manifest.capabilities.includes("trailer"));
  assert.deepEqual(manifest.trailerByIds, ["imdb"]);
  const inside = validateManifest(JSON.stringify({ ...base, enhancements: { "40": { capabilities: ["trailer"], trailerByIds: ["imdb"] } } })).manifest;
  assert.deepEqual([inside.capabilities, inside.trailerByIds], [["search", "resolve"], []]);
  assert.equal(inside.enhancementsDropped.length, 1);
});

/** validate's answer for a plugin that exports a trailer and whose manifest also has [extra]. */
async function validated(extra) {
  const dir = mkdtempSync(join(tmpdir(), "kino-trailer-"));
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ ...base, ...extra }));
    writeFileSync(join(dir, "plugin.js"), "export async function search(){ return [] }\nexport async function resolve(){ return null }\nexport async function trailer(){ return null }\n");
    const r = await validate(dir);
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    return { warnings: r.warnings, notes: r.notes.filter((n) => n.startsWith("trailerByIds:")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("validate explains the field where it counts and says nothing where it is left out", async () => {
  assert.deepEqual(await validated({ ...TRAILER, trailerByIds: ["imdb"] }), { warnings: [], notes: [trailerByIdsNote()] });
  assert.match(trailerByIdsNote(), /Kino 1\.2\.0 or later also calls trailer\(\{ type, ids \}\).*share 8 s/);
  assert.deepEqual(await validated(TRAILER), { warnings: [], notes: [] });
});

test("validate warns about what the app leaves out, and about a list with no trailer behind it", async () => {
  for (const bad of ["imdb", [], ["anilist"], { imdb: true }]) {
    assert.deepEqual(await validated({ ...TRAILER, trailerByIds: bad }), { warnings: [BAD], notes: [] }, JSON.stringify(bad));
  }
  assert.deepEqual(await validated({ ...TRAILER, trailerByIds: ["imdb", "anilist"] }), { warnings: [BAD], notes: [trailerByIdsNote()] });
  assert.deepEqual(await validated({ trailerByIds: ["imdb"] }), { warnings: [`trailerByIds: ${T.needsTrailerMessage}`], notes: [] });
});

test("no consent line: the sheet is the same with or without the field", () => {
  const lines = (extra) => consentLines(validateManifest(JSON.stringify({ ...base, ...TRAILER, ...extra })).manifest);
  assert.deepEqual(lines({ trailerByIds: ["imdb", "tmdb"] }), lines({}));
});
