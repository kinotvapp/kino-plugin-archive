// A trailer answer as the app keeps it (contract.json output.trailer, PluginOutput.trailer), and `run.mjs <folder> trailer`.
// Its "from" (Kino 1.2.0, additive) names where the video comes from instead of the plugin. PluginTrailerOutputTest is the app's side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkOutput, contract, validateManifest } from "../contract.mjs";

const T = contract.output.trailer;
const base = {
  id: "trail", name: "Trail", version: "1.0.0", apiVersion: 39, entry: "plugin.js", hosts: ["cdn.example.com"], capabilities: ["search", "resolve"],
  enhancements: { "40": { capabilities: ["trailer"] } }, trailerByIds: ["imdb"],
};
const { manifest } = validateManifest(JSON.stringify(base));
const check = (answer) => checkOutput("trailer", answer, manifest);
const MP4 = { url: "https://cdn.example.com/t.mp4", height: 720 };

test("the contract: from is additive from Kino 1.2.0, one line of at most 24 characters", () => {
  assert.equal(contract.additiveFromApp["trailer.from"], "1.2.0");
  assert.ok(T.fields.includes("from"));
  assert.equal(T.fromMaxChars, 24);
});

test("from is kept trimmed; anything that is not one short line is dropped with a note, and the trailer stays", () => {
  const longest = "x".repeat(T.fromMaxChars);
  for (const [given, kept] of [[" IMDb ", "IMDb"], [longest, longest], ["", undefined], [null, undefined]]) {
    const { value, drops } = check({ sources: [MP4], from: given });
    assert.deepEqual([value.from, drops], [kept, []], JSON.stringify(given));
  }
  for (const bad of [longest + "x", "IM\nDb", 5, { es: "IMDb" }]) {
    const { value, drops } = check({ sources: [MP4], from: bad });
    assert.equal(value.from, undefined, JSON.stringify(bad));
    assert.equal(value.sources.length, 1);
    assert.equal(drops.length, 1);
    assert.match(drops[0], /^trailer: from dropped \(a string of at most 24 characters/);
  }
});

test("only the plugin's own hosts, at most eight, HLS told from mp4, and no source is no trailer", () => {
  const { value, drops } = check({
    sources: [{ url: "https://elsewhere.example.org/t.mp4" }, { url: "http://cdn.example.com/t.mp4" }, null, MP4, { url: "https://cdn.example.com/t.m3u8" }],
    title: " Duna ", expiresInSeconds: 60, durationMs: -1, thumbnail: "javascript:x",
  });
  assert.deepEqual(value, {
    sources: [{ url: MP4.url, mime: "video/mp4", height: 720 }, { url: "https://cdn.example.com/t.m3u8", mime: "application/x-mpegURL" }],
    headers: {}, expiresInSeconds: 60, title: "Duna",
  });
  assert.equal(drops.length, 3);
  assert.equal(check({ sources: Array.from({ length: 9 }, (_, i) => ({ url: `https://cdn.example.com/${i}.mp4` })) }).value.sources.length, T.maxSources);
  for (const none of [null, "x", [], {}, { sources: [] }, { sources: [{ url: "https://elsewhere.example.org/t.mp4" }] }]) {
    assert.equal(check(none).value, null, JSON.stringify(none));
  }
});

test("run.mjs asks with a ref or with ids, and says what the Home's sheet would", () => {
  const run = join(dirname(fileURLToPath(import.meta.url)), "..", "run.mjs");
  const dir = mkdtempSync(join(tmpdir(), "kino-trailer-"));
  const trailer = (body, arg) => {
    writeFileSync(join(dir, "plugin.js"), `export async function search(){ return [] }\nexport async function resolve(){ return null }\nexport async function trailer(title){ ${body} }\n`);
    const r = spawnSync(process.execPath, [run, dir, "trailer", arg], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return { value: JSON.parse(r.stdout), said: r.stderr };
  };
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(base));
    const answer = `return { sources: [{ url: "https://cdn.example.com/" + (title.ids ? title.ids.imdb : title) + ".mp4" }], from: title.ids && "IMDb" }`;
    const theirs = trailer(answer, '{"type":"movie","ids":{"imdb":"tt0133093"}}');
    assert.equal(theirs.value.sources[0].url, "https://cdn.example.com/tt0133093.mp4");
    assert.match(theirs.said, /Tráiler en IMDb/);
    const own = trailer(answer, "duna");
    assert.equal(own.value.sources[0].url, "https://cdn.example.com/duna.mp4");
    assert.match(own.said, /Tráiler en Trail/);
    const none = trailer("return null", "duna");
    assert.equal(none.value, null);
    assert.match(none.said, /no trailer/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
