import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "mcp", "cli.mjs");

function run(args, { keepStdin = false } = {}) {
  return new Promise((done) => {
    const c = spawn(process.execPath, [CLI, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const t = setTimeout(() => { c.kill(); done({ code: "timeout", out, err }); }, 5000);
    c.stdout.on("data", (d) => { out += d; });
    c.stderr.on("data", (d) => { err += d; });
    c.on("close", (code) => { clearTimeout(t); done({ code, out, err }); });
    if (!keepStdin) c.stdin.end();
  });
}

test("no argument prints usage and exits 0 without reading stdin", async () => {
  const r = await run([], { keepStdin: true });
  assert.equal(r.code, 0);
  for (const w of ["mcp", "init", "validate", "run", "seal", "push", "mcpServers"]) assert.match(r.out, new RegExp(w));
});

test("unknown subcommand exits 2", async () => {
  const r = await run(["nope"], { keepStdin: true });
  assert.equal(r.code, 2);
});

test("mcp answers initialize", () => {
  const r = spawnSync(process.execPath, [CLI, "mcp"], {
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }) + "\n",
    encoding: "utf8", timeout: 5000,
  });
  assert.match(r.stdout, /"id":1/);
  assert.match(r.stdout, /protocolVersion/);
});

test("validate passes through to the kit", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-cli-"));
  writeFileSync(join(dir, "kino-plugin.json"), "{}");
  const r = spawnSync(process.execPath, [CLI, "validate", dir], { encoding: "utf8", timeout: 20000 });
  assert.notEqual(r.status, 0);
  assert.ok((r.stderr + r.stdout).length > 0);
});

test("push passes through to dev.mjs push (a folder without a manifest is refused by it)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-cli-"));
  const r = spawnSync(process.execPath, [CLI, "push", dir], { encoding: "utf8", timeout: 20000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no kino-plugin\.json/);
});
