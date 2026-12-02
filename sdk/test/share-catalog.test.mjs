// "shareCatalog" (Kino 0.9.94, additive): a boolean in the manifest, like the app reads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract, validateManifest } from "../contract.mjs";

const manifest = (extra = {}) => ({
  id: "demo", name: "Demo", version: "1.0.0", apiVersion: 13, entry: "plugin.js",
  hosts: ["example.com"], capabilities: ["search", "resolve"], ...extra,
});

test("validateManifest: shareCatalog is a boolean", () => {
  for (const ok of [true, false]) assert.equal(validateManifest(JSON.stringify(manifest({ shareCatalog: ok }))).ok, true);
  for (const bad of ["no", "false", 0, null, {}]) {
    assert.deepEqual(validateManifest(JSON.stringify(manifest({ shareCatalog: bad }))),
      { ok: false, field: "shareCatalog", message: contract.manifest.shareCatalog.notBooleanMessage }, String(bad));
  }
});
