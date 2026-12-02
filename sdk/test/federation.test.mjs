// apiVersion 31 (plugin federation) in the kit: consumes by author, kino.plugins.callAll / providers, an item's origin.
import test from "node:test";
import assert from "node:assert/strict";
import { parseConsumes, parseProvides, createProtocolCaller } from "../protocol.mjs";
import { screenItems } from "../contract.mjs";

const catalog = parseProvides({
  catalog: { summary: "c", types: { Item: { id: "string", title: "string" } }, calls: { search: { in: { q: "string" }, out: "Item[]" } } },
});
const provider = (id, name, repo, answer = () => [{ id: "a", title: "A" }]) =>
  ({ id, name, repo, version: "1.0.0", doors: catalog, plugin: { proto_catalog_search: answer } });

test("an author entry parses at apiVersion 31 and is refused below it", () => {
  const [use] = parseConsumes({ mine: { author: "Acme-Plugins", door: "catalog", calls: ["search"] } }, 31);
  assert.equal(use.author, "acme-plugins");
  assert.equal(use.repo, null);
  assert.throws(() => parseConsumes({ mine: { author: "acme-plugins", door: "catalog" } }, 30), /author.*31/);
  assert.throws(() => parseConsumes({ mine: { author: "acme-plugins", repo: "a/b", door: "catalog" } }, 31), /exactly one/);
  assert.throws(() => parseConsumes({ mine: { door: "catalog" } }, 31), /exactly one/);
  assert.throws(() => parseConsumes({ mine: { author: "not an owner", door: "catalog" } }, 31), /GitHub owner/);
});

test("callAll asks every provider of the author, in name order, and keeps each failure apart", async () => {
  const consumes = parseConsumes({ mine: { author: "acme-plugins", door: "catalog", calls: ["search"] } }, 31);
  const caller = createProtocolCaller({
    consumes,
    providers: [
      provider("zulu", "Zulu", "acme-plugins/kino-plugin-zulu"),
      provider("alpha", "Alpha", "acme-plugins/kino-plugin-alpha", () => { throw new Error("boom"); }),
      provider("tmdb", "TMDB", "kinotvapp/kino-plugin-tmdb"),
    ],
  });
  const all = await caller.callAll("mine", "search", { q: "dune" });
  assert.deepEqual(all.map((e) => [e.name, e.ok]), [["Alpha", false], ["Zulu", true]]);
  assert.equal(all[0].code, "provider_failed");
  assert.deepEqual(all[1].value, [{ id: "a", title: "A" }]);
  const only = await caller.callAll("mine", "search", { q: "dune" }, ["Acme-Plugins/kino-plugin-zulu"]);
  assert.deepEqual(only.map((e) => e.name), ["Zulu"]);
  assert.deepEqual(caller.providers("mine").map((p) => p.repo), ["acme-plugins/kino-plugin-alpha", "acme-plugins/kino-plugin-zulu"]);
  await assert.rejects(caller.call("mine", "search", { q: "x" }), (e) => e.code === "bad_input");
});

test("a screen card keeps its origin only when asked to (apiVersion 31)", () => {
  const card = [{ id: "a", ref: "m:1", title: "A", kind: "movie", origin: "Acme-Plugins/kino-plugin-alpha" }];
  assert.equal(screenItems(card, 10, () => {}, true, true)[0].origin, "acme-plugins/kino-plugin-alpha");
  assert.equal(screenItems(card, 10, () => {}, true, false)[0].origin, undefined);
  const dropped = [];
  assert.equal(screenItems([{ ...card[0], origin: "https://x.example" }], 10, (l) => dropped.push(l), true, true)[0].origin, undefined);
  assert.match(dropped.join("\n"), /origin is not a GitHub owner\/name/);
});
