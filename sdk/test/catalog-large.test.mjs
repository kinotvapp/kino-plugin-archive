// "catalogLarge": true (owner 2026-11-29; additive, no new apiVersion): the kit mirrors the app's large kino.catalog limits,
// its free-space guard and its manifest rule (only beside the catalog capability). No consent line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract, validateManifest } from "../contract.mjs";
import { catalogAnswer, createKino, newCatalogState } from "../kino-shim.mjs";
import { consentLines } from "../validate.mjs";

const manifest = (extra = {}) => ({
  id: "demo", name: "Demo", version: "1.0.0", apiVersion: 13, entry: "plugin.js",
  hosts: ["example.com"], capabilities: ["search", "resolve", "catalog"], ...extra,
});
const batch = (from, n = 500) => JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ id: "id" + (from + i), title: "t" })) });

test("contract.json: the large limits, the key and its messages", () => {
  const L = contract.catalog.large;
  assert.equal(L.manifestKey, "catalogLarge");
  assert.equal(L.maxItems, 1000000);
  assert.equal(L.maxDbBytes, 512 * 1048576);
  assert.equal(L.minFreeBytes, 500 * 1048576);
  assert.ok(contract.catalog.maxOffset >= L.maxItems - 1, "maxOffset reaches the last item");
  assert.equal(contract.additiveFromApp["manifest.catalogLarge"], "0.9.94");
  assert.equal(contract.manifest.catalogLarge.requires, "catalog");
});

test("validateManifest: catalogLarge needs the catalog capability and a boolean", () => {
  assert.equal(validateManifest(JSON.stringify(manifest({ catalogLarge: true }))).ok, true);
  assert.equal(validateManifest(JSON.stringify(manifest({ catalogLarge: false, capabilities: ["search", "resolve"] }))).ok, true);
  assert.deepEqual(validateManifest(JSON.stringify(manifest({ catalogLarge: true, capabilities: ["search", "resolve"] }))),
    { ok: false, field: "catalogLarge", message: contract.manifest.catalogLarge.needsCatalogMessage });
  for (const bad of ["true", 1, null, {}]) {
    assert.deepEqual(validateManifest(JSON.stringify(manifest({ catalogLarge: bad }))),
      { ok: false, field: "catalogLarge", message: contract.manifest.catalogLarge.notBooleanMessage }, String(bad));
  }
});

test("no consent line: the sheet is the same with or without the key", () => {
  const plain = JSON.parse(JSON.stringify(manifest()));
  assert.deepEqual(consentLines({ ...plain, catalogLarge: true }), consentLines(plain));
});

test("a large catalog goes past 100,000 items; a normal one stops there", () => {
  const normal = newCatalogState();
  const large = newCatalogState(undefined, { large: true, freeBytes: Infinity });
  assert.equal(large.maxDbBytes, contract.catalog.large.maxDbBytes);
  for (let from = 0; from < contract.catalog.maxItems; from += 500) {
    catalogAnswer(normal, "upsert", batch(from));
    catalogAnswer(large, "upsert", batch(from));
  }
  assert.deepEqual(JSON.parse(catalogAnswer(normal, "upsert", batch(100000))),
    { error: { code: "limit", message: "kino.catalog.upsert: the catalog is full (maxItems 100000)" } });
  assert.deepEqual(JSON.parse(catalogAnswer(large, "upsert", batch(100000))), { count: 500 });
  assert.equal(JSON.parse(catalogAnswer(large, "count", "{}")).count, 100500);
});

test("a large catalog's upsert is refused with limit while the device is low on free space, once per batch", () => {
  let free = contract.catalog.large.minFreeBytes - 1, asked = 0;
  const state = newCatalogState(undefined, { large: true, freeBytes: () => { asked++; return free; } });
  assert.deepEqual(JSON.parse(catalogAnswer(state, "upsert", batch(0))),
    { error: { code: "limit", message: contract.catalog.large.lowSpaceMessage } });
  assert.equal(asked, 1);
  assert.equal(JSON.parse(catalogAnswer(state, "count", "{}")).count, 0);
  free = contract.catalog.large.minFreeBytes;
  assert.deepEqual(JSON.parse(catalogAnswer(state, "upsert", batch(0))), { count: 500 });
  // A normal catalog never asks.
  const normal = newCatalogState(undefined, { freeBytes: () => { throw new Error("asked"); } });
  assert.deepEqual(JSON.parse(catalogAnswer(normal, "upsert", batch(0, 1))), { count: 1 });
});

test("createKino: the manifest's catalogLarge picks the large catalog, and catalogFreeBytes is the device's free space", async () => {
  const { kino } = createKino(manifest({ catalogLarge: true }), { catalogFreeBytes: 0 });
  await assert.rejects(kino.catalog.upsert([{ id: "a", title: "t" }]), (e) => e.code === "limit" && e.message === contract.catalog.large.lowSpaceMessage);
  const ok = createKino(manifest({ catalogLarge: true }), { catalogFreeBytes: contract.catalog.large.minFreeBytes }).kino;
  assert.deepEqual(await ok.catalog.upsert([{ id: "a", title: "t" }]), { count: 1 });
  const plain = createKino(manifest(), { catalogFreeBytes: 0 }).kino;
  assert.deepEqual(await plain.catalog.upsert([{ id: "a", title: "t" }]), { count: 1 });
});
