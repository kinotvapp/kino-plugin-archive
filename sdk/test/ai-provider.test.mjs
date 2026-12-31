// node --test plugins/sdk/test/ai-provider.test.mjs   (Node 18+)
// apiVersion 44 "aiProvider": a plugin that can be Kino's AI. The kit prints the red consent line, checks an aiAnswer answer's
// shape and says what Kino would do with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { contract, validateManifest } from "../contract.mjs";
import { aiAnswerOf } from "../protocol.mjs";
import { simulateStream } from "../run.mjs";
import { validate } from "../validate.mjs";

const A = contract.aiProvider;
const manifest = { id: "brain", name: "Brain", version: "1.0.0", apiVersion: 44, entry: "plugin.js", hosts: ["api.example.com"], capabilities: ["aiProvider"] };
const request = { request: { url: "https://api.example.com/v1/chat", body: "{}" }, format: "sse", pick: "choices.0.delta.content", model: "m" };
const check = (answer) => aiAnswerOf(answer, manifest);

function folder(script, run) {
  const dir = mkdtempSync(join(tmpdir(), "kino-ai-"));
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(manifest));
    writeFileSync(join(dir, "plugin.js"), script);
    return run(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the manifest: alone at 44, refused below, the export is required", async () => {
  assert.equal(validateManifest(JSON.stringify(manifest)).ok, true);
  assert.equal(validateManifest(JSON.stringify({ ...manifest, apiVersion: 43 })).message, 'The "aiProvider" capability needs apiVersion 44');
  const dir = mkdtempSync(join(tmpdir(), "kino-ai-"));
  try {
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(manifest));
    writeFileSync(join(dir, "plugin.js"), "export async function aiAnswer(){ return null }\n");
    const r = await validate(dir);
    assert.deepEqual(r.problems, []);
    assert.ok(r.consent.some((l) => (l.text ?? l).includes(A.consentLine.es)), JSON.stringify(r.consent));
    writeFileSync(join(dir, "plugin.js"), "export async function other(){ return null }\n");
    assert.match((await validate(dir)).problems.join("\n"), /aiAnswer/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("each answer, and what Kino would do with it", () => {
  assert.match(check(request).does, /run this request.*choices\.0\.delta\.content/);
  assert.match(check({ text: " hola " }).does, /show this text/);
  assert.equal(check({ text: " hola " }).value.text, "hola");
  assert.equal(check({ text: "x".repeat(A.limits.maxTextChars + 5) }).value.text.length, A.limits.maxTextChars);
  assert.match(check({ toolCalls: [{ id: "1", name: "f", arguments: "{}" }] }).does, /show this text/);
  assert.match(check(null).does, /ask another AI/);
  assert.match(check({ retryAfterMs: 1e9 }).does, /wait 3600 s/);
  for (const bad of [{}, { text: "  " }, "hola", { ...request, format: "json" }, { ...request, pick: "" },
    { ...request, request: { url: "http://api.example.com/v1" } }, { ...request, request: { url: "https://other.example.org/v1" } }]) {
    assert.throws(() => check(bad), JSON.stringify(bad));
  }
});

test("run.mjs calls aiAnswer with a whole request and says what Kino would do", () => {
  folder("export async function aiAnswer(req){ return { text: [req.from, req.live, req.messages.at(-1).content, req.tried.length].join(' ') } }\n", (dir) => {
    const run = join(dirname(fileURLToPath(import.meta.url)), "..", "run.mjs");
    const r = spawnSync(process.execPath, [run, dir, "aiAnswer", "hola"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).text, "kino true hola 0");
    assert.match(r.stderr, /show this text/);
  });
});

test("an SSE pick crosses lists with a number, as Kino's", () => {
  const sse = 'data: {"choices":[{"delta":{"content":"ho"}}]}\ndata: {"choices":[{"delta":{"content":"la"}}]}\ndata: [DONE]\n';
  assert.equal(simulateStream({ key: "k", pick: ["choices", "0", "delta", "content"] }, sse).text, "hola");
});
