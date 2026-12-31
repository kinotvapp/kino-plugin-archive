// A store that searches GitHub directly (contract.json kinoStore.github): "pluginStore.github", the "github" reason, and the
// answer's "more" and "asOf". Additive: nothing here refuses a manifest.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOutput, contract, validateManifest } from "../contract.mjs";
import { validate } from "../validate.mjs";

const G = contract.kinoStore.github;
const base = { id: "shop", name: "Shop", version: "1.0.0", apiVersion: 15, entry: "plugin.js", hosts: ["archive.org"], capabilities: ["pluginStore"] };

test("the contract carries the reason, the rounds and the answer fields", () => {
  assert.deepEqual(contract.kinoStore.syncReasons, ["schedule", "reload", G.reason]);
  assert.deepEqual(contract.kinoStore.answerFields.storeSync.slice(-2), ["more", "asOf"]);
  assert.deepEqual([G.maxRounds, G.resumeMs], [30, 600000]);
});

test("pluginStore.github counts only when true and never refuses", () => {
  const read = (github) => validateManifest(JSON.stringify({ ...base, pluginStore: { github } })).manifest.pluginStore;
  assert.equal(read(true).github, true);
  for (const nothing of [false, undefined, "yes", 1, null]) assert.equal(read(nothing).github, undefined, JSON.stringify(nothing));
});

test("validate warns about a github value that is not a boolean", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-github-"));
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ ...base, pluginStore: { github: "yes" } }));
    writeFileSync(join(dir, "plugin.js"), "export async function storeSync(){ return { full: true, entries: [] } }\n");
    const r = await validate(dir);
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    assert.deepEqual(r.warnings, [G.notBooleanMessage]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an answer keeps a well formed more and asOf, and drops anything else", () => {
  const kept = (extra) => checkOutput("storeSync", { full: false, entries: [], ...extra }, validateManifest(JSON.stringify(base)).manifest);
  assert.deepEqual(kept({ more: { done: 60, total: 124 }, asOf: 5 }).value, { full: false, entries: [], more: { done: 60, total: 124 }, asOf: 5 });
  for (const bad of [{ done: 2, total: 1 }, { done: -1, total: 1 }, { done: "1", total: 2 }, {}]) assert.equal(kept({ more: bad }).value.more, undefined, JSON.stringify(bad));
  for (const bad of [0, -1, "5", 1.5]) assert.equal(kept({ asOf: bad }).value.asOf, undefined, JSON.stringify(bad));
});
