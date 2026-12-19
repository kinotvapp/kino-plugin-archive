import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, utimesSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { loadText, splitSections, search, findSection, DOCS_URL } from "../mcp/docs.mjs";

const fixture = fileURLToPath(new URL("./fixtures/mcp-docs.txt", import.meta.url));
const server = fileURLToPath(new URL("../mcp/server.mjs", import.meta.url));
const secs = splitSections(readFileSync(fixture, "utf8"));
const M = "https://kinotvapp.github.io/kino-plugins/en/manifest/";

test("splitSections gives each heading its page url and anchor", () => {
  assert.equal(secs.find((s) => s.heading === "Sealed secrets").url, `${M}#sealed-secrets`);
  assert.equal(secs.find((s) => s.heading === "The manifest").url, M);
  assert.equal(secs.find((s) => s.heading === "Kino plugins: the complete authoring guide, for AI assistants").url, "https://kinotvapp.github.io/kino-plugins/");
  assert.ok(!secs.some((s) => s.heading === "not a heading"));
});

test("search ranks a heading hit above a body hit", () => {
  const r = search(secs, "sealed secrets");
  assert.equal(r[0].heading, "Sealed secrets");
  assert.ok(r.length > 1 && r[0].score > r[1].score);
});

test("findSection is exact, then case-insensitive, then contains", () => {
  assert.equal(findSection(secs, "Hosts").heading, "Hosts");
  assert.equal(findSection(secs, "kino.FETCH").heading, "kino.fetch");
  assert.equal(findSection(secs, "sealed").heading, "Sealed secrets");
  assert.equal(findSection(secs, "zzz"), undefined);
});

function cache(mtimeMs) {
  const dir = mkdtempSync(join(tmpdir(), "mcpdocs-"));
  const p = join(dir, "llms-full.txt");
  writeFileSync(p, "old");
  utimesSync(p, mtimeMs / 1000, mtimeMs / 1000);
  return dir;
}
const boom = async () => { throw new Error("offline"); };

test("loadText uses a fresh cache without fetching", async () => {
  const t = Date.now();
  assert.equal(await loadText(DOCS_URL, { cacheDir: cache(t), fetchImpl: boom, now: () => t, file: "" }), "old");
});
test("loadText refetches a stale cache", async () => {
  const t = Date.now(), ttlMs = 1000;
  const r = await loadText(DOCS_URL, { cacheDir: cache(t), ttlMs, now: () => t + ttlMs + 1, file: "", fetchImpl: async () => ({ ok: true, text: async () => "new" }) });
  assert.equal(r, "new");
});
test("loadText falls back to a stale cache offline", async () => {
  const t = Date.now();
  assert.equal(await loadText(DOCS_URL, { cacheDir: cache(t), now: () => t + 9e9, fetchImpl: boom, file: "" }), "old");
});
test("loadText throws naming the url and KINO_MCP_DOCS_FILE with no cache and no network", async () => {
  await assert.rejects(loadText(DOCS_URL, { cacheDir: join(tmpdir(), "mcpdocs-none-" + Date.now()), fetchImpl: boom, file: "" }),
    (e) => e.message.includes(DOCS_URL) && e.message.includes("KINO_MCP_DOCS_FILE"));
});

async function call(env, calls) {
  const p = spawn(process.execPath, [server], { env: { ...process.env, KINO_MCP_DOCS_FILE: "", ...env }, stdio: ["pipe", "pipe", "ignore"] });
  const rl = createInterface({ input: p.stdout });
  const replies = [];
  const done = new Promise((res) => rl.on("line", (l) => { replies.push(JSON.parse(l)); if (replies.length === calls.length + 1) res(); }));
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } }) + "\n");
  calls.forEach((c, i) => p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...c }) + "\n"));
  await done;
  p.kill();
  return replies.sort((a, b) => a.id - b.id).slice(1);
}

test("kino_docs_search over stdio returns the fixture's section", async () => {
  const [r] = await call({ KINO_MCP_DOCS_FILE: fixture }, [{ method: "tools/call", params: { name: "kino_docs_search", arguments: { query: "sealed secrets" } } }]);
  assert.match(r.result.content[0].text, /Sealed secrets/);
  assert.ok(r.result.content[0].text.includes(M));
});

test("kino_docs_search offline with no cache is an isError result and the server still answers ping", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpdocs-empty-"));
  const [a, b] = await call({ TMPDIR: dir, TEMP: dir, TMP: dir, KINO_MCP_DOCS_URL_OVERRIDE: "http://127.0.0.1:9/x" },
    [{ method: "tools/call", params: { name: "kino_docs_search", arguments: { query: "seal" } } }, { method: "ping" }]);
  assert.equal(a.result.isError, true);
  assert.match(a.result.content[0].text, /KINO_MCP_DOCS_FILE/);
  assert.deepEqual(b.result, {});
});

test("an attr_list suffix gives the anchor and leaves the heading clean", () => {
  const s = secs.find((x) => x.heading === "Tokens (apiVersion 4)");
  assert.ok(s);
  assert.equal(s.url, "https://kinotvapp.github.io/kino-plugins/en/kino-api/#tokens");
  assert.ok(!s.heading.includes("{"));
});

test("a cache write failure does not discard the download", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcpdocs-"));
  const asFile = join(dir, "file");
  writeFileSync(asFile, "x");
  assert.equal(await loadText(DOCS_URL, { cacheDir: asFile, file: "", fetchImpl: async () => ({ ok: true, text: async () => "new" }) }), "new");
});

test("search: a giant body and a dump section never outrank a small heading match", () => {
  const big = (heading) => ({ heading, url: "u", page: "p", body: "seal secret ".repeat(500) });
  const small = { heading: "Seal a secret", url: "s", page: "p", body: "short" };
  const r = search([big("Hard rules"), big("kino.d.ts"), big("`contract.json`"), small], "seal secret");
  assert.equal(r[0].heading, "Seal a secret");
  assert.ok(!r.some((x) => /kino\.d\.ts|contract\.json/.test(x.heading)));
});
