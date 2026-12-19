import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTools, readResources } from "../mcp/tools-read.mjs";
import { findKit, SERVER_SDK } from "../mcp/kit.mjs";

const tool = (n) => readTools.find((t) => t.name === n).handler;
const kit = findKit();
const contract = JSON.parse(readFileSync(kit.contractPath, "utf8"));

test("overview names the contract's max apiVersion and every capability", async () => {
  const { text } = await tool("kino_contract")({});
  assert.ok(text.includes(`..${contract.maxApiVersion}`));
  for (const n of Object.keys(contract.capabilities.apiVersions)) assert.ok(text.includes(n), n);
  assert.ok(text.includes("Ask kino_contract { topic }"));
});

test("topic returns that block as JSON", async () => {
  const { text, isError } = await tool("kino_contract")({ topic: "fetch" });
  assert.ok(!isError);
  const body = text.slice(text.indexOf("{"), text.indexOf("\n\nkino.d.ts:"));
  assert.deepEqual(JSON.parse(body), contract.fetch);
});

test("unknown topic is isError listing the topics", async () => {
  const r = await tool("kino_contract")({ topic: "zzzzqq" });
  assert.ok(r.isError && r.text.includes("fetch"));
});

test("topic with no kino.d.ts next to the contract says where it is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpc-"));
  mkdirSync(join(dir, "sdk"));
  writeFileSync(join(dir, "sdk", "validate.mjs"), "");
  writeFileSync(join(dir, "contract.json"), JSON.stringify({ apiVersion: 1, maxApiVersion: 2, fetch: { a: 1 } }));
  const r = await tool("kino_contract")({ topic: "fetch", folder: dir });
  assert.ok(!r.isError && r.text.includes("kino.d.ts is not in this kit copy"));
});

test("examples lists what the kit has, or says where they live", async () => {
  const { text } = await tool("kino_examples")({});
  assert.ok(text.includes("kinotvapp/kino-plugin-archive — the simplest start"));
  assert.ok(text.includes(" — ") && (text.split("\n").length > 2 || text.includes("https://github.com/kinotvapp/kino-plugin-sdk/tree/main/examples")));
});

test("example by name returns its manifest file", { skip: !["../../docs/plugins/examples", "../examples"].some((d) => existsSync(join(SERVER_SDK, d, "player-clock"))) && "no player-clock example in this layout" }, async () => {
  const { text } = await tool("kino_examples")({ name: "player-clock" });
  assert.ok(text.includes("--- kino-plugin.json ---"));
});

test("resources serve the contract and kino.d.ts", async () => {
  const r = readResources.find((x) => x.uri === "kino://contract.json");
  assert.equal(JSON.parse(await r.read()).maxApiVersion, contract.maxApiVersion);
  assert.ok(readResources.some((x) => x.uri === "kino://kino.d.ts"));
});

test("fetch topic stays small and starts with the contract's first key", async () => {
  const { text, isError } = await tool("kino_contract")({ topic: "fetch" });
  assert.ok(!isError && text.length < 20000);
  assert.ok(text.includes(Object.keys(contract.fetch)[0]));
});

test("dotted topic returns that sub-block", async () => {
  const { text, isError } = await tool("kino_contract")({ topic: "Manifest.secrets" });
  assert.ok(!isError);
  assert.ok(text.startsWith("manifest.secrets: "));
  assert.deepEqual(JSON.parse(text.slice("manifest.secrets: ".length, text.indexOf("\n\nkino.d.ts:"))), contract.manifest.secrets);
});

test("a large block lists its keys instead of dumping", async () => {
  const { text } = await tool("kino_contract")({ topic: "manifest" });
  assert.ok(text.includes("secrets") && text.includes("chars") && text.includes("kino://contract.json"));
  assert.ok(text.length < 20000);
});

test("unknown dotted topic is isError listing the keys at that level", async () => {
  const r = await tool("kino_contract")({ topic: "manifest.zzzzqq" });
  assert.ok(r.isError && r.text.includes("secrets"));
});

test("topics games and screen.web return the Kino Games blocks", async () => {
  for (const topic of ["games", "screen.web"]) {
    const { text, isError } = await tool("kino_contract")({ topic });
    assert.ok(!isError, text);
    assert.ok(text.includes("manifest.screen.web") && text.includes("kinoWeb") && text.includes('"maxTotalBytes": 128000000'), topic);
  }
});

test("kino_examples points at the Kino Games scaffold and the engine check", async () => {
  const { text } = await readTools.find((t) => t.name === "kino_examples").handler({});
  assert.match(text, /--kind game/);
  assert.match(text, /sdk\/game\/check/);
});
