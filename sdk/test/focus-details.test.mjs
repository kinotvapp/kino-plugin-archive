// apiVersion 35 (Kino 0.9.94, additive), focusDetails: `focusData` / `focusSlot` as the kit reads them (PluginScreenOutput.sharedProps, focusDataOf).
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract } from "../contract.mjs";
import { checkScreenTree } from "../screen.mjs";

const read = (t, lang = "es") => checkScreenTree(t, lang, undefined, { apiVersion: 35 });
const card = (key, extra = {}) => ({ type: "Card", key, onTap: "tap", children: [{ type: "Text", text: "t" }], ...extra });
const col = (...children) => ({ type: "Column", children });
const find = (n, key) => (n.key === key ? n : (n.children ?? []).map((c) => find(c, key)).find(Boolean));
const IMG = "https://img.example.com/a.jpg";

test("the contract pins the slots, the limits and the additive version", () => {
  const F = contract.manifest.screen.focusDetails;
  assert.equal(F.dataField, "focusData");
  assert.equal(F.slotField, "focusSlot");
  assert.deepEqual(F.dataFields, ["backdrop", "logo", "title", "titleEn", "subtitle", "subtitleEn", "ref", "kind", "id", "adult"]);
  assert.deepEqual(F.slots, { backdrop: "image", title: "text", subtitle: "text", play: "button", logo: "image" });
  assert.deepEqual(contract.manifest.screen.context.capsValues, ["immersive", "focusDetails", "searchHere", "focusLogo", "steadyTimers", "stream", "lifecycle", "doorStream", "adultUnlock", "updateResolver", "drawing", "fonts"]);
  assert.equal(F.crossfadeMs, 250);
  assert.equal(contract.additiveFromApp.focusDetails, "0.9.94");
});

test("focusData is read on a node that takes focus, in the person's language", () => {
  const t = col(card("a", { focusData: { backdrop: IMG, title: "Hola", titleEn: "Hi", subtitle: "2024", subtitleEn: "2024 EN", ref: "m1", kind: "movie" } }));
  assert.deepEqual(find(read(t).tree, "a").focusData, { backdrop: IMG, title: "Hola", subtitle: "2024", ref: "m1", kind: "movie" });
  assert.deepEqual(find(read(t, "en").tree, "a").focusData, { backdrop: IMG, title: "Hi", subtitle: "2024 EN", ref: "m1", kind: "movie" });
  assert.deepEqual(read(t).dropped, []);
});

test("bad focusData fields are dropped, logged, and what is valid stays", () => {
  const r = read(col(card("a", { focusData: { backdrop: "javascript:x", title: 5, ref: "", kind: "bogus", subtitle: "ok" } })));
  assert.deepEqual(find(r.tree, "a").focusData, { subtitle: "ok" });
  assert.ok(r.dropped.some((d) => d.includes("focusData backdrop")), r.dropped.join("\n"));
  assert.ok(r.dropped.some((d) => d.includes("focusData kind")), r.dropped.join("\n"));
});

test("id travels with a ref, is validated, and is not kept alone", () => {
  assert.deepEqual(find(read(col(card("a", { focusData: { ref: "r", kind: "movie", id: "abc-1" } }))).tree, "a").focusData, { ref: "r", kind: "movie", id: "abc-1" });
  assert.equal(find(read(col(card("a", { focusData: { title: "t", id: "abc" } }))).tree, "a").focusData.id, undefined);
  const bad = read(col(card("a", { focusData: { ref: "r", kind: "movie", id: "a b" } })));
  assert.equal(find(bad.tree, "a").focusData.id, undefined);
  assert.ok(bad.dropped.some((d) => d.includes("focusData id")), bad.dropped.join("\n"));
});

test("adult travels with a ref only and must be a boolean", () => {
  assert.equal(find(read(col(card("a", { focusData: { ref: "r", kind: "movie", adult: true } }))).tree, "a").focusData.adult, true);
  assert.equal(find(read(col(card("a", { focusData: { title: "t", adult: true } }))).tree, "a").focusData.adult, undefined);
  const bad = read(col(card("a", { focusData: { ref: "r", kind: "movie", adult: "yes" } })));
  assert.equal(find(bad.tree, "a").focusData.adult, undefined);
  assert.ok(bad.dropped.some((d) => d.includes("focusData adult")), bad.dropped.join("\
"));
});

test("a kind with no ref is not kept; empty or non-object focusData is left off", () => {
  assert.equal(find(read(col(card("a", { focusData: { title: "x", kind: "movie" } }))).tree, "a").focusData.kind, undefined);
  assert.equal(find(read(col(card("a", { focusData: {} }))).tree, "a").focusData, undefined);
  const r = read(col(card("a", { focusData: "x" })));
  assert.equal(find(r.tree, "a").focusData, undefined);
  assert.ok(r.dropped.includes("screen: card focusData is not an object, ignored"), r.dropped.join("\n"));
});

test("focusData on a node that takes no focus is ignored, logged", () => {
  const r = read(col({ type: "Text", key: "t", text: "a", focusData: { title: "x" } }));
  assert.equal(find(r.tree, "t").focusData, undefined);
  assert.ok(r.dropped.includes("screen: text focusData works only on a node that takes focus, ignored"), r.dropped.join("\n"));
});

test("focusSlot is read on an image, a text and a button", () => {
  const r = read(col(
    { type: "Image", key: "bg", url: IMG, alt: "", focusSlot: "backdrop" },
    { type: "Text", key: "ti", text: "x", focusSlot: "title" },
    { type: "Text", key: "su", text: "x", focusSlot: "subtitle" },
    { type: "Button", key: "pl", label: "Ver", focusSlot: "play", onPressed: "x" },
  ));
  assert.deepEqual(["bg", "ti", "su", "pl"].map((k) => find(r.tree, k).focusSlot), ["backdrop", "title", "subtitle", "play"]);
  assert.deepEqual(r.dropped, []);
});

test("an invalid slot name, or a slot on the wrong kind of node, is dropped, logged", () => {
  const bad = read(col({ type: "Text", key: "ti", text: "x", focusSlot: "headline" }));
  assert.equal(find(bad.tree, "ti").focusSlot, undefined);
  assert.ok(bad.dropped.some((d) => d.includes("focusSlot") && d.includes("is not one of backdrop, title, subtitle, play, logo")), bad.dropped.join("\n"));
  for (const name of ["constructor", "__proto__", "toString"]) {
    const r = read(col({ type: "Text", key: "ti", text: "x", focusSlot: name }));
    assert.equal(find(r.tree, "ti").focusSlot, undefined, name);
  }
  const wrong = read(col({ type: "Text", key: "ti", text: "x", focusSlot: "backdrop" }));
  assert.equal(find(wrong.tree, "ti").focusSlot, undefined);
  assert.ok(wrong.dropped.some((d) => d.includes("focusSlot") && d.includes("works only on")), wrong.dropped.join("\n"));
});

test("focusData.logo is a picture address; the logo slot works only on an image", () => {
  assert.deepEqual(find(read(col(card("a", { focusData: { logo: IMG } }))).tree, "a").focusData, { logo: IMG });
  const bad = read(col(card("a", { focusData: { logo: "javascript:x", title: "ok" } })));
  assert.deepEqual(find(bad.tree, "a").focusData, { title: "ok" });
  assert.ok(bad.dropped.some((d) => d.includes("focusData logo")), bad.dropped.join("\n"));
  const ok = read(col({ type: "Image", key: "lg", url: IMG, alt: "", focusSlot: "logo" }));
  assert.equal(find(ok.tree, "lg").focusSlot, "logo");
  const wrong = read(col({ type: "Text", key: "ti", text: "x", focusSlot: "logo" }));
  assert.equal(find(wrong.tree, "ti").focusSlot, undefined);
  assert.ok(wrong.dropped.some((d) => d.includes("focusSlot") && d.includes("works only on a image")), wrong.dropped.join("\n"));
});
