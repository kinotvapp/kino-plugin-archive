// The homeWidget capability (apiVersion 35, additive): a plugin's widget() feeds Kino's home-screen widget. Mirrors PluginHomeWidgetTest.
import assert from "node:assert/strict";
import test from "node:test";
import { checkOutput, contract, validateManifest } from "../contract.mjs";

const W = contract.kinoHomeWidget;
const manifest = (over = {}) => ({
  id: "news", name: "News", version: "1.0.0", apiVersion: 35, entry: "plugin.js", hosts: ["img.example.org", "*.cdn.example.org"],
  capabilities: ["home", "resolve", "homeWidget"], ...over,
});
const parsed = (over) => validateManifest(JSON.stringify(manifest(over)));
const item = (over = {}) => ({ title: "Titulo", ref: "r1", kind: "movie", ...over });
const check = (value, over) => checkOutput("widget", value, parsed(over).manifest);

test("contract: homeWidget is 35 (0.9.94), additive, needs the widget export and no approval", () => {
  assert.equal(W.capability, "homeWidget");
  assert.equal(W.apiVersion, 35);
  assert.equal(W.export, "widget");
  assert.equal(contract.capabilities.apiVersions.homeWidget, 35);
  assert.deepEqual(contract.capabilities.exports.homeWidget, ["widget"]);
  assert.equal(contract.capabilities.declarative.includes("homeWidget"), false);
  assert.equal(contract.capabilities.needsApproval.includes("homeWidget"), false);
  assert.ok(contract.manifest.enhancements.capabilities.includes("homeWidget"));
  assert.equal(contract.additiveFromApp["capability.homeWidget"], "0.9.94");
  assert.equal(contract.maxApiVersion, 35);
});

test("the manifest: homeWidget is valid at 35 and refused below it", () => {
  assert.equal(parsed().ok, true, JSON.stringify(parsed()));
  const old = parsed({ apiVersion: 34 });
  assert.equal(old.ok, false);
  assert.equal(old.message, 'The "homeWidget" capability needs apiVersion 35');
});

test("a good answer keeps the title and the items", () => {
  const { value, drops } = check({ title: "Nuevos", items: [item({ subtitle: "Hoy", image: "https://img.example.org/a.jpg", id: "x1" })] });
  assert.deepEqual(value, { title: "Nuevos", items: [{ title: "Titulo", subtitle: "Hoy", image: "https://img.example.org/a.jpg", ref: "r1", kind: "movie", id: "x1" }] });
  assert.deepEqual(drops, []);
});

test("a backdrop is kept like an image; a bad one drops the item", () => {
  const { value, drops } = check({ title: "N", items: [
    item({ image: "https://img.example.org/a.jpg", backdrop: "https://a.cdn.example.org/w.jpg" }),
    item({ title: "B", ref: "r2", backdrop: "http://img.example.org/w.jpg" }), item({ title: "C", ref: "r3", backdrop: "https://other.example.net/w.jpg" }),
    item({ title: "D", ref: "r4", backdrop: 5 }), item({ title: "E", ref: "r5" }),
  ] });
  assert.deepEqual(value.items.map((i) => i.title), ["Titulo", "E"]);
  assert.equal(value.items[0].backdrop, "https://a.cdn.example.org/w.jpg");
  assert.equal(drops.filter((d) => /backdrop must be/.test(d)).length, 3);
});

test("at most six items; the rest is told", () => {
  const { value, drops } = check({ title: "N", items: Array.from({ length: 9 }, (_, i) => item({ title: `T${i}`, ref: `r${i}` })) });
  assert.equal(value.items.length, 6);
  assert.ok(drops.some((d) => /beyond 6/.test(d)));
});

test("an item that breaks a rule is dropped and the others stay", () => {
  const { value, drops } = check({
    title: "N",
    items: [item(), item({ ref: "" }), item({ kind: "game" }), item({ title: "x".repeat(61) }), item({ image: "http://img.example.org/a.jpg" }),
      item({ image: "https://other.example.net/a.jpg" }), item({ id: "bad id" }), item({ title: "Otro", ref: "r9", id: "o9" })],
  });
  assert.deepEqual(value.items.map((i) => i.title), ["Titulo", "Otro"]);
  assert.equal(drops.length, 6);
});

test("an image on a wildcard host passes; userinfo and a long address do not", () => {
  assert.equal(check({ title: "N", items: [item({ image: "https://a.cdn.example.org/p.png" })] }).value.items[0].image, "https://a.cdn.example.org/p.png");
  assert.equal(check({ title: "N", items: [item({ image: "https://u:p@img.example.org/p.png" })] }).value.items.length, 0);
  assert.equal(check({ title: "N", items: [item({ image: `https://img.example.org/${"a".repeat(2100)}` })] }).value.items.length, 0);
});

test("a missing or long heading becomes the plugin's name", () => {
  assert.equal(check({ items: [item()] }).value.title, "News");
  assert.equal(check({ title: "x".repeat(41), items: [item()] }).value.title, "News");
});

test("an answer that is not an object or has no items list fails", () => {
  assert.throws(() => check(null), /object/);
  assert.throws(() => check([1]), /object/);
  assert.throws(() => check({ title: "a" }), /items/);
  assert.deepEqual(check({ title: "a", items: [] }).value.items, []);
});

test("a repeated id keeps the first and control characters are scrubbed", () => {
  const { value } = check({ title: "N", items: [item({ title: "A", ref: "r1", id: "same" }), item({ title: "B", ref: "r2", id: "same" }), item({ title: "Li\u0000nea", ref: "r3" })] });
  assert.deepEqual(value.items.map((i) => i.title), ["A", "Linea"]);
});

test("an adult item is always dropped, and kinds the plugin may not list are too", () => {
  const { value, drops } = check({ title: "N", items: [item({ adult: true }), item({ kind: "series" }), item({ title: "Ok", ref: "r2", id: "ok" })] });
  assert.deepEqual(value.items.map((i) => i.title), ["Ok"]);
  assert.ok(drops.some((d) => /18\+/.test(d)));
  assert.ok(drops.some((d) => /episodes/.test(d)));
  const withEpisodes = check({ title: "N", items: [item({ kind: "series" })] }, { capabilities: ["home", "resolve", "episodes", "homeWidget"] });
  assert.equal(withEpisodes.value.items.length, 1);
  assert.ok(contract.kinoHomeWidget.itemFields.includes("adult"));
});
