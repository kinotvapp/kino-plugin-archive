// apiVersion 42 `devices`: the platforms a plugin appears on (ManifestParser.devicesOf, PluginManifest.availableOn).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { availableOn, contract, validateManifest } from "../contract.mjs";
import { DEVICES, KINDS, scaffold } from "../init.mjs";
import { validate } from "../validate.mjs";

const base = (o = {}) => JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", apiVersion: 42, entry: "plugin.js", hosts: ["example.com"], capabilities: ["search", "resolve"], ...o });

test("contract: devices is apiVersion 42 with the screen node's names, and enhancements may carry it", () => {
  assert.equal(contract.maxApiVersion, 42);
  assert.equal(contract.manifest.devices.apiVersion, 42);
  assert.deepEqual(contract.manifest.devices.values, ["phone", "tv", "desktop"]);
  assert.deepEqual(DEVICES, contract.manifest.devices.values);
  assert.ok(contract.manifest.enhancements.fields.includes("devices"));
  assert.ok(contract.kinoStore.entryFields.includes("devices"));
});

test("validate accepts devices in Kino's order and refuses an empty list, an unknown value or a repeat", () => {
  const r = validateManifest(base({ devices: ["tv", "phone"] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.manifest.devices, ["phone", "tv"]);
  assert.equal(availableOn(r.manifest, "tv"), true);
  assert.equal(availableOn(r.manifest, "desktop"), false);
  assert.equal(validateManifest(base()).manifest.devices, null);
  assert.equal(availableOn(validateManifest(base()).manifest, "desktop"), true);
  for (const bad of [[], ["watch"], ["tv", "tv"], "tv"]) {
    const no = validateManifest(base({ devices: bad }));
    assert.equal(no.ok, false, JSON.stringify(bad));
    assert.equal(no.field, "devices");
    assert.equal(no.message, contract.manifest.devices.badMessage);
  }
});

test("below 42 a top-level devices is ignored; enhancements[42] brings it, a bad one drops the block", () => {
  assert.equal(validateManifest(base({ apiVersion: 41, devices: ["tv"] })).manifest.devices, null);
  const m = validateManifest(base({ apiVersion: 41, enhancements: { 42: { devices: ["tv"] } } })).manifest;
  assert.deepEqual(m.devices, ["tv"]);
  assert.deepEqual(m.enhancementsApplied, [42]);
  const d = validateManifest(base({ apiVersion: 41, enhancements: { 42: { devices: [] } } })).manifest;
  assert.equal(d.devices, null);
  assert.ok(d.enhancementsDropped[0].includes(contract.manifest.devices.badMessage));
});

test("validate warns about a top-level devices below apiVersion 42", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-devices-"));
  try {
    scaffold(dir, { host: "example.com" });
    const m = JSON.parse(readFileSync(join(dir, "kino-plugin.json"), "utf8"));
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ ...m, devices: ["tv"] }));
    const r = await validate(dir);
    assert.ok(r.warnings.some((w) => w.includes('"devices" needs apiVersion 42')), r.warnings.join("\n"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("init --devices writes the field for every kind, in enhancements[42] below apiVersion 42, and the kit accepts it", async () => {
  for (const kind of [null, ...KINDS]) {
    const dir = mkdtempSync(join(tmpdir(), "kino-init-devices-"));
    try {
      scaffold(dir, { kind, devices: ["tv", "phone"] });
      const m = JSON.parse(readFileSync(join(dir, "kino-plugin.json"), "utf8"));
      const written = m.apiVersion >= 42 ? m.devices : m.enhancements["42"].devices;
      assert.deepEqual(written, ["phone", "tv"], String(kind));
      assert.deepEqual(validateManifest(JSON.stringify(m)).manifest.devices, ["phone", "tv"], String(kind));
      if (kind === null) assert.deepEqual((await validate(dir)).problems, []);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const dir = mkdtempSync(join(tmpdir(), "kino-init-store-devices-"));
  try {
    scaffold(dir, { store: "local", devices: ["desktop"] });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "kino-plugin.json"), "utf8")).enhancements["42"].devices, ["desktop"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => scaffold(mkdtempSync(join(tmpdir(), "kino-x-")), { devices: ["watch"] }), /--devices/);
});

test("devices in an enhancements block keyed below 42 drops the block with its reason, and validate warns", async () => {
  const m = validateManifest(base({ apiVersion: 20, enhancements: { 30: { devices: ["tv"] } } })).manifest;
  assert.equal(m.devices, null);
  assert.deepEqual(m.enhancementsDropped, ['enhancements.30: "devices" needs the key 42 or above']);
  const dir = mkdtempSync(join(tmpdir(), "kino-devices-low-"));
  try {
    scaffold(dir, { host: "example.com" });
    const raw = JSON.parse(readFileSync(join(dir, "kino-plugin.json"), "utf8"));
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ ...raw, enhancements: { 30: { devices: ["tv"] } } }));
    const r = await validate(dir);
    assert.ok(r.warnings.some((w) => w.includes('"devices" needs the key 42 or above')), r.warnings.join("\n"));
    assert.ok(!r.problems.some((w) => w.includes('"devices" needs the key')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
