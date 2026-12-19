import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const server = fileURLToPath(new URL("../mcp/server.mjs", import.meta.url));

// Sends requests to a spawned server, returns replies by id.
async function ask(...reqs) {
  const p = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "ignore"] });
  const rl = createInterface({ input: p.stdout });
  const out = {};
  const done = new Promise((res) => rl.on("line", (l) => { const m = JSON.parse(l); out[m.id] = m; if (Object.keys(out).length === reqs.length) res(); }));
  reqs.forEach(([id, method, params]) => p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
  await done;
  p.kill();
  return out;
}

test("prompts/list names the three prompts", async () => {
  const r = await ask([1, "prompts/list"]);
  assert.deepEqual(r[1].result.prompts.map((p) => p.name), ["new-plugin", "debug-plugin", "upgrade-api-version"]);
});

test("new-plugin puts the site in its text", async () => {
  const r = await ask([1, "prompts/get", { name: "new-plugin", arguments: { site: "https://example.org" } }]);
  const text = r[1].result.messages[0].content.text;
  assert.match(text, /https:\/\/example\.org/);
  assert.match(text, /kino_create_plugin/);
});

test("debug-plugin without fn is -32602", async () => {
  const r = await ask([1, "prompts/get", { name: "debug-plugin", arguments: { folder: "x" } }]);
  assert.equal(r[1].error.code, -32602);
});

test("new-plugin never has the assistant handle a secret value", async () => {
  const r = await ask([1, "prompts/get", { name: "new-plugin", arguments: { site: "https://example.org" } }]);
  assert.match(r[1].result.messages[0].content.text, /never ask/);
});

test("new-plugin and debug-plugin end with the optional kino_push step", async () => {
  const r = await ask([1, "prompts/get", { name: "new-plugin", arguments: { site: "https://example.org" } }], [2, "prompts/get", { name: "debug-plugin", arguments: { folder: "x", fn: "search" } }]);
  for (const id of [1, 2]) {
    const lines = r[id].result.messages[0].content.text.trim().split("\n");
    assert.match(lines.at(-1), /^\d+\. Optional: try it on a device with kino_push/);
  }
});
