// The manifest's "screenshots" (contract.json manifest.screenshots): sample pictures the Kino Plugins store copies into its
// entries. Additive (every apiVersion) and never a refusal: validate warns about what the store cannot use.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contract } from "../contract.mjs";
import { validate } from "../validate.mjs";

const S = contract.manifest.screenshots;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const base = { id: "shots", name: "Shots", version: "1.0.0", apiVersion: 1, entry: "plugin.js", hosts: ["archive.org"], capabilities: ["search", "resolve"] };

async function warned(screenshots) {
  const dir = mkdtempSync(join(tmpdir(), "kino-shots-"));
  try {
    mkdirSync(join(dir, "previews"));
    writeFileSync(join(dir, "previews", "1.png"), PNG);
    writeFileSync(join(dir, "previews", "big.png"), Buffer.concat([PNG, Buffer.alloc(S.warnBytes)]));
    writeFileSync(join(dir, "previews", "text.jpg"), "hello");
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ ...base, screenshots }));
    writeFileSync(join(dir, "plugin.js"), "export async function search(){ return [] }\nexport async function resolve(){ return null }\n");
    const r = await validate(dir);
    assert.equal(r.ok, true, JSON.stringify(r.problems));
    return r.warnings;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the contract carries the field: additive, 8 at most, a warning above 500 KB", () => {
  assert.equal(contract.additiveFromApp["manifest.screenshots"], "1.3.0");
  assert.equal(S.max, contract.kinoStore.limits.maxScreenshots);
  assert.equal(S.warnBytes, 500 * 1024);
});

test("validate says nothing about pictures the store can use", async () => {
  for (const good of [undefined, ["previews/1.png"], ["https://img.example.com/a.webp"]]) assert.deepEqual(await warned(good), [], JSON.stringify(good));
});

test("validate warns, and never refuses, over what is wrong", async () => {
  const one = async (value, pattern) => {
    const w = await warned(value);
    assert.equal(w.length, 1, JSON.stringify(w));
    assert.match(w[0], pattern);
  };
  for (const bad of ["previews/1.png", [], {}]) await one(bad, /must be a list/);
  for (const bad of ["../1.png", "/1.png", "previews/1.gif", "http://img.example.com/a.png", "https://1.2.3.4/a.png", 7]) await one([bad], /is left out/);
  await one(["previews/2.png"], /was not found/);
  await one(["previews/text.jpg"], /is not a png, jpg or webp/);
  await one(["previews/big.png"], /bigger than 500 KB/);
  await one(Array(9).fill("previews/1.png"), /first 8/);
});
