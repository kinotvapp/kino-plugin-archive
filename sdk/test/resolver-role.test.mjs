// The resolver role (apiVersion 34, contract.protocol.resolverRole and contract.output.embed): a consumes entry by role, and a
// resolve() Stream that hands a video server's page to the installed resolver as `embed`. The kit mirrors the app's
// ProtocolManifest.parseRoleUse and PluginOutput.embedStreamOf.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkOutput, contract, validateManifest } from "../contract.mjs";
import { parseConsumes } from "../protocol.mjs";

const base = { id: "demo", name: "Demo", version: "1.0.0", entry: "plugin.js", hosts: ["api.example.com"] };
const m = (extra = {}) => {
  const r = validateManifest(JSON.stringify({ ...base, apiVersion: 34, capabilities: ["search", "resolve"], ...extra }));
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.manifest;
};

test("the contract carries the role: its door, its one call, its limits", () => {
  const r = contract.protocol.resolverRole;
  assert.equal(r.apiVersion, 34);
  assert.equal(r.role, "resolver");
  assert.equal(r.door, "resolver");
  assert.deepEqual(r.calls, ["resolve"]);
  assert.equal(r.export, "proto_resolver_resolve");
  assert.deepEqual([r.maxProviders, r.maxRescuePages, r.rescueBudgetMs, r.embedBudgetMs], [3, 6, 25000, 30000]);
  assert.equal(contract.protocol.consumes.roleApiVersion, 34);
  assert.ok(contract.protocol.consumes.fields.includes("role"));
  assert.deepEqual(contract.output.embed, { $comment: contract.output.embed.$comment, apiVersion: 34, field: "embed", refererField: "referer" });
});

test("a role entry: the standard door (named or left out), only resolve, no streams, from apiVersion 34", () => {
  assert.deepEqual(parseConsumes({ r: { role: "resolver", calls: ["resolve"] } }, 34),
    [{ alias: "r", repo: null, role: "resolver", door: "resolver", calls: ["resolve"], streams: [] }]);
  assert.equal(parseConsumes({ r: { role: "resolver", door: "resolver" } }, 34)[0].door, "resolver");
  assert.throws(() => parseConsumes({ r: { role: "resolver" } }, 33), /"role" needs apiVersion 34/);
  assert.throws(() => parseConsumes({ r: { role: "catalog" } }, 34), /"role" must be "resolver"/);
  assert.throws(() => parseConsumes({ r: { role: "resolver", door: "other" } }, 34), /door is "resolver"/);
  assert.throws(() => parseConsumes({ r: { role: "resolver", calls: ["unpack"] } }, 34), /answers only "resolve", not "unpack"/);
  assert.throws(() => parseConsumes({ r: { role: "resolver", streams: ["s"] } }, 34), /calls only, never streams/);
  assert.throws(() => parseConsumes({ r: { role: "resolver", repo: "o/r", door: "resolver" } }, 34), /exactly one of "repo", "author" and "role"/);
});

test("an embed Stream: the page and its referer, the plugin's own tracks kept, a url wins", () => {
  const out = checkOutput("resolve", { embed: "https://voe.example/e/abc", referer: "https://site.example/m/1", label: "Voe" }, m()).value;
  assert.equal(out.embed, "https://voe.example/e/abc");
  assert.equal(out.referer, "https://site.example/m/1");
  const both = checkOutput("resolve", { url: "https://api.example.com/v.m3u8", embed: "https://voe.example/e/abc" }, m());
  assert.equal(both.value.url, "https://api.example.com/v.m3u8");
  assert.ok(both.drops.some((d) => d.includes("both url and embed")));
  assert.throws(() => checkOutput("resolve", { embed: "ftp://voe.example/e/abc" }, m()), /zero videos/);
});

test("below apiVersion 34 an embed is ignored: the stream has no video, unless enhancements 34 turns it on", () => {
  const old = validateManifest(JSON.stringify({ ...base, apiVersion: 32, capabilities: ["search", "resolve"] })).manifest;
  assert.throws(() => checkOutput("resolve", { embed: "https://voe.example/e/abc" }, old));
  const enhanced = validateManifest(JSON.stringify({ ...base, apiVersion: 32, capabilities: ["search", "resolve"], enhancements: { 34: {} } }));
  assert.equal(enhanced.ok, true, JSON.stringify(enhanced));
  assert.equal(checkOutput("resolve", { embed: "https://voe.example/e/abc" }, enhanced.manifest).value.embed, "https://voe.example/e/abc");
});
