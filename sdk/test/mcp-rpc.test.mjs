import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { serve } from "../mcp/rpc.mjs";

const spec = {
  name: "t", version: "1",
  tools: [
    { name: "echo", description: "d", inputSchema: { type: "object" }, handler: async (a) => ({ text: a.s ?? "", isError: !!a.err }) },
    { name: "slow", description: "d", inputSchema: { type: "object" }, handler: async () => { await new Promise((r) => setTimeout(r, 500)); return { text: "late" }; } },
    { name: "boom", description: "d", inputSchema: { type: "object" }, handler: async () => { throw new Error("kaboom"); } },
  ],
  resources: [
    { uri: "kino://a", name: "a", description: "d", mimeType: "text/plain", read: async () => "AAA" },
    { uri: "kino://fs", name: "fs", description: "d", mimeType: "text/plain", read: async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); } },
  ],
  prompts: [{ name: "p", description: "d", arguments: [{ name: "x", description: "d", required: true }], render: (a) => `got ${a.x}` }],
};

// Sends raw lines, returns the first `n` reply objects.
async function run(lines, n = lines.length) {
  const input = new PassThrough(), output = new PassThrough();
  serve(spec, { input, output });
  const replies = [];
  const rl = createInterface({ input: output });
  const done = new Promise((res) => rl.on("line", (l) => { replies.push(JSON.parse(l)); if (replies.length === n) res(); }));
  for (const l of lines) input.write(l + "\n");
  await done;
  input.end();
  return replies.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}
const req = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

test("initialize echoes a supported protocol version", async () => {
  const [a, b] = await run([req(1, "initialize", { protocolVersion: "2025-03-26" }), req(2, "initialize", { protocolVersion: "1999-01-01" })]);
  assert.equal(a.result.protocolVersion, "2025-03-26");
  assert.equal(b.result.protocolVersion, "2025-06-18");
  assert.match(a.result.instructions, /kino_validate/);
});

test("tools/call runs the handler and maps isError", async () => {
  const [a, b] = await run([req(1, "tools/call", { name: "echo", arguments: { s: "hi" } }), req(2, "tools/call", { name: "echo", arguments: { s: "x", err: true } })]);
  assert.deepEqual(a.result, { content: [{ type: "text", text: "hi" }], isError: false });
  assert.equal(b.result.isError, true);
});

test("unknown tool is an isError result, not a protocol error", async () => {
  const [a] = await run([req(1, "tools/call", { name: "nope" })]);
  assert.equal(a.error, undefined);
  assert.equal(a.result.isError, true);
  assert.equal(a.result.content[0].text, "unknown tool nope");
});

test("a throwing handler is an isError result", async () => {
  const [a] = await run([req(1, "tools/call", { name: "boom" })]);
  assert.equal(a.result.isError, true);
  assert.equal(a.result.content[0].text, "kaboom");
});

test("notifications get no reply", async () => {
  const [a] = await run([JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), req(2, "ping")], 1);
  assert.equal(a.id, 2);
  assert.deepEqual(a.result, {});
});

test("bad JSON is -32700; a batch is -32600; unknown method is -32601", async () => {
  const [a, b, c] = await run(["{nope", "[]", req(3, "zzz")]);
  assert.equal(a.error.code, -32700);
  assert.equal(a.id, null);
  assert.equal(b.error.code, -32600);
  assert.equal(c.error.code, -32601);
});

test("lists, resources/read and prompts/get work", async () => {
  const r = await run([req(1, "resources/read", { uri: "kino://a" }), req(2, "prompts/get", { name: "p", arguments: { x: "1" } }), req(3, "tools/list"), req(4, "resources/list"), req(5, "prompts/list")]);
  assert.equal(r[0].result.contents[0].text, "AAA");
  assert.equal(r[1].result.messages[0].content.text, "got 1");
  assert.equal(r[2].result.tools[0].handler, undefined);
  assert.equal(r[3].result.resources[0].uri, "kino://a");
  assert.equal(r[4].result.prompts[0].name, "p");
});

test("resources/read unknown uri is -32602", async () => {
  const [a] = await run([req(1, "resources/read", { uri: "kino://zz" })]);
  assert.equal(a.error.code, -32602);
});

test("prompts/get without a required argument is -32602", async () => {
  const [a] = await run([req(1, "prompts/get", { name: "p" })]);
  assert.equal(a.error.code, -32602);
});

test("server.mjs answers initialize and tools/list over real stdio", async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../mcp/server.mjs", import.meta.url))]);
  const replies = [];
  const rl = createInterface({ input: child.stdout });
  const done = new Promise((res) => rl.on("line", (l) => { replies.push(JSON.parse(l)); if (replies.length === 4) res(); }));
  child.stdin.write([req(1, "initialize", { protocolVersion: "2025-06-18" }), req(2, "tools/list"), req(3, "resources/list"), req(4, "prompts/list")].join("\n") + "\n");
  await done;
  replies.sort((a, b) => a.id - b.id);
  child.kill();
  assert.equal(replies[0].result.serverInfo.name, "kino-plugin-sdk");
  assert.match(replies[0].result.serverInfo.version, /^api-\d+$/);
  const shape = (list, strs, extra, banned) => {
    assert.ok(Array.isArray(list));
    for (const e of list) {
      for (const k of strs) assert.equal(typeof e[k], "string");
      extra(e);
      assert.equal(banned in e, false);
    }
    assert.equal(new Set(list.map((e) => e.name)).size, list.length);
  };
  shape(replies[1].result.tools, ["name", "description"], (e) => assert.equal(typeof e.inputSchema, "object"), "handler");
  shape(replies[2].result.resources, ["uri", "name"], () => {}, "read");
  shape(replies[3].result.prompts, ["name"], (e) => assert.ok(Array.isArray(e.arguments)), "render");
});

test("a thrown fs-style error replies with integer code -32603", async () => {
  const [a] = await run([req(1, "resources/read", { uri: "kino://fs" })]);
  assert.equal(a.error.code, -32603);
});

test("a slow tool does not block a later ping", async () => {
  const input = new PassThrough(), output = new PassThrough();
  serve(spec, { input, output });
  const ids = [];
  const done = new Promise((res) => createInterface({ input: output }).on("line", (l) => { ids.push(JSON.parse(l).id); if (ids.length === 2) res(); }));
  input.write(req(3, "tools/call", { name: "slow" }) + "\n" + req(4, "ping") + "\n");
  await done;
  assert.deepEqual(ids, [4, 3]);
});

test("inherited Object.prototype names are not methods", async () => {
  const [r] = await run([JSON.stringify({ jsonrpc: "2.0", id: 1, method: "toString" })]);
  assert.equal(r.error.code, -32601);
});
