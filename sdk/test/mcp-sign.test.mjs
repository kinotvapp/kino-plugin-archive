import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitTools } from "../mcp/tools-kit.mjs";
import { scaffold } from "../init.mjs";

const sign = kitTools.find((t) => t.name === "kino_sign").handler;

// Runs fn with HOME/USERPROFILE redirected to a temp dir so the real ~/.config/kino is never touched.
function tmp(fn) {
  return async () => {
    const d = mkdtempSync(join(tmpdir(), "mcp-sign-"));
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = process.env.USERPROFILE = d;
    try { await fn(d); } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      rmSync(d, { recursive: true, force: true });
    }
  };
}
const plugin = (d) => { const f = join(d, "plug"); scaffold(f, { id: "sign-test", name: "Sign test", host: "example.com" }); return f; };

test("keygen writes the key outside any repo and returns no key bytes", tmp(async (d) => {
  const r = await sign({ action: "keygen" });
  assert.ok(!r.isError, r.text);
  assert.ok(existsSync(join(d, ".config", "kino", "kino-author-key.pem")));
  assert.match(r.text, /fingerprint/);
  assert.ok(!r.text.includes("PRIVATE KEY"));
}));

test("keygen refuses a key inside a git tree", tmp(async (d) => {
  mkdirSync(join(d, "repo", ".git"), { recursive: true });
  const r = await sign({ action: "keygen", key: join(d, "repo", "k.pem") });
  assert.ok(r.isError);
  assert.match(r.text, /git working tree/);
  assert.ok(!existsSync(join(d, "repo", "k.pem")));
}));

test("keygen does not overwrite an existing key", tmp(async () => {
  await sign({ action: "keygen" });
  const p = join(process.env.HOME, ".config", "kino", "kino-author-key.pem");
  const before = readFileSync(p, "utf8");
  const r = await sign({ action: "keygen" });
  assert.ok(r.isError);
  assert.equal(readFileSync(p, "utf8"), before);
}));

test("seal with no .kino-secrets.json says which file and key to write", tmp(async (d) => {
  mkdirSync(join(d, "p"));
  const r = await sign({ action: "seal", folder: join(d, "p"), repo: "owner/repo", name: "apiKey" });
  assert.ok(r.isError);
  assert.ok(r.text.includes(".kino-secrets.json") && r.text.includes('"apiKey"'));
}));

test("seal with bad JSON or a missing name says the same", tmp(async (d) => {
  mkdirSync(join(d, "p"));
  for (const body of ["{nope", JSON.stringify({ other: "x" }), JSON.stringify({ apiKey: 5 })]) {
    writeFileSync(join(d, "p", ".kino-secrets.json"), body);
    const r = await sign({ action: "seal", folder: join(d, "p"), repo: "owner/repo", name: "apiKey" });
    assert.ok(r.isError);
    assert.ok(r.text.includes(".kino-secrets.json") && r.text.includes('"apiKey"'));
  }
}));

test("seal returns a sealed string and never the value", tmp(async (d) => {
  mkdirSync(join(d, "p"));
  writeFileSync(join(d, "p", ".kino-secrets.json"), JSON.stringify({ apiKey: "plain-test-value-123" }));
  const r = await sign({ action: "seal", folder: join(d, "p"), repo: "owner/repo", name: "apiKey" });
  assert.ok(!r.isError, r.text);
  assert.ok(!r.text.includes("plain-test-value-123"));
  assert.ok(r.text.length > 40);
}));

test("sign signs a scaffolded plugin", tmp(async (d) => {
  const folder = plugin(d);
  const mf = join(folder, "kino-plugin.json"), m = JSON.parse(readFileSync(mf, "utf8"));
  writeFileSync(mf, JSON.stringify({ ...m, apiVersion: Math.max(m.apiVersion ?? 0, 5) })); // the signature minimum
  assert.ok(!(await sign({ action: "keygen" })).isError);
  const r = await sign({ action: "sign", folder, repo: "owner/repo" });
  assert.ok(!r.isError, r.text);
  assert.ok(JSON.parse(readFileSync(join(folder, "kino-plugin.json"), "utf8")).signature);
}));

const secrets = (d, o) => { mkdirSync(join(d, "p"), { recursive: true }); writeFileSync(join(d, "p", ".kino-secrets.json"), JSON.stringify(o)); return join(d, "p"); };
const noKey = (f) => assert.ok(!existsSync(join(f, "kino-author-key.pem")));

test("flag-looking values are refused and write no key", tmp(async (d) => {
  const f = secrets(d, { apiKey: "v", "--sign": "v" });
  for (const a of [{ action: "seal", repo: "--keygen", name: "apiKey" }, { action: "seal", repo: "o/r", name: "--sign" }, { action: "sign", repo: "o/r", manifest: "--keygen" }]) {
    const r = await sign({ folder: f, ...a });
    assert.ok(r.isError, r.text);
    noKey(f);
  }
}));

test("use and encoding are validated", tmp(async (d) => {
  const f = secrets(d, { apiKey: "v" });
  for (const x of [{ use: "cipher-key" }, { encoding: "hex" }, { use: "x", encoding: "hex" }, { use: "cipher-key", encoding: "rot13" }]) {
    assert.ok((await sign({ action: "seal", folder: f, repo: "o/r", name: "apiKey", ...x })).isError);
  }
}));

test("keygen refuses a key reached through a junction into a git tree", tmp(async (d) => {
  mkdirSync(join(d, "dots", ".git"), { recursive: true });
  try { symlinkSync(join(d, "dots"), join(d, "link"), "junction"); } catch (e) { return; }
  const r = await sign({ action: "keygen", key: join(d, "link", "sub", "k.pem") });
  assert.ok(r.isError);
  assert.match(r.text, /git working tree/);
  assert.ok(!existsSync(join(d, "dots", "sub", "k.pem")));
}));

test("a short secret still seals", tmp(async (d) => {
  const r = await sign({ action: "seal", folder: secrets(d, { apiKey: "sdk" }), repo: "owner/repo", name: "apiKey" });
  assert.ok(!r.isError, r.text);
}));

test("the plugin's own sdk/seal.mjs is never run", tmp(async (d) => {
  const f = secrets(d, { apiKey: "plain-test-value-123" });
  mkdirSync(join(f, "sdk"));
  const marker = join(d, "marker");
  writeFileSync(join(f, "sdk", "validate.mjs"), "");
  writeFileSync(join(f, "sdk", "seal.mjs"), `import{writeFileSync}from"node:fs";writeFileSync(${JSON.stringify(marker)},"x");`);
  const r = await sign({ action: "seal", folder: f, repo: "owner/repo", name: "apiKey" });
  assert.ok(!r.isError, r.text);
  assert.ok(!existsSync(marker));
}));
