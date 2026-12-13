// "bundleVersions" (apiVersion 31): the minimum version of a bundled plugin; a key not in "bundles" is ignored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract, validateManifest } from "../contract.mjs";

const manifest = (extra = {}) => JSON.stringify({
  id: "demo", name: "Demo", version: "1.0.0", apiVersion: 31, entry: "plugin.js",
  hosts: ["example.com"], capabilities: ["search", "resolve"], bundles: ["a/b"], ...extra,
});
const bad = contract.manifest.bundleVersions.badMessage;

test("bundleVersions: valid minimum, keyed as written in bundles; unknown keys are ignored", () => {
  const r = validateManifest(manifest({ bundleVersions: { "A/B": "0.0.10", "c/d": "1.0.0" } }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.manifest.bundleVersions, { "a/b": "0.0.10" });
});

test("bundleVersions: invalid forms are refused", () => {
  assert.deepEqual(validateManifest(manifest({ bundleVersions: { "a/b": "1.0" } })), { ok: false, field: "bundleVersions", message: bad });
  assert.deepEqual(validateManifest(manifest({ bundleVersions: { "https://x.example/p": "1.0.0" } })), { ok: false, field: "bundleVersions", message: bad });
  assert.deepEqual(validateManifest(manifest({ bundleVersions: ["a/b"] })), { ok: false, field: "bundleVersions", message: bad });
  assert.deepEqual(validateManifest(manifest({ apiVersion: 30, bundles: undefined, bundleVersions: { "a/b": "1.0.0" } })),
    { ok: false, field: "bundleVersions", message: contract.manifest.bundleVersions.apiMessage });
});
