import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitTools } from "../mcp/tools-kit.mjs";

const tool = (n) => kitTools.find((t) => t.name === n);
async function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), "kino mcp "));
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const create = (dir, extra = {}) => tool("kino_create_plugin").handler({ folder: join(dir, "my plugin"), id: "demo", ...extra });

test("create_plugin scaffolds, copies the kit and validates", async () => {
  await withTmp(async (dir) => {
    const r = await create(dir);
    assert.ok(!r.isError, r.text);
    const f = join(dir, "my plugin");
    for (const p of ["kino-plugin.json", "sdk/validate.mjs", "sdk/mcp/server.mjs", "contract.json"]) assert.ok(existsSync(join(f, p)), p);
    assert.ok(!existsSync(join(f, "sdk/test")));
    assert.match(r.text, /plugin's own sdk\//);
  });
});

test("create_plugin with bundle skips validate and says to build", async () => {
  await withTmp(async (dir) => {
    const r = await create(dir, { bundle: true });
    assert.match(r.text, /npm install && npm run build/);
  });
});

test("create_plugin does not overwrite an existing sdk/", async () => {
  await withTmp(async (dir) => {
    const f = join(dir, "my plugin");
    mkdirSync(join(f, "sdk"), { recursive: true });
    writeFileSync(join(f, "sdk/validate.mjs"), "// marker\n");
    await create(dir);
    assert.equal(readFileSync(join(f, "sdk/validate.mjs"), "utf8"), "// marker\n");
  });
});

test("validate on the scaffold uses the plugin's own kit; a broken manifest is isError", async () => {
  await withTmp(async (dir) => {
    await create(dir);
    const f = join(dir, "my plugin");
    const ok = await tool("kino_validate").handler({ folder: f });
    assert.match(ok.text, /plugin's own sdk\//);
    writeFileSync(join(f, "kino-plugin.json"), "{}");
    assert.equal((await tool("kino_validate").handler({ folder: f })).isError, true);
  });
});

test("run passes env through and drops KINO_SDK_NO_SANDBOX", async () => {
  await withTmp(async (dir) => {
    await create(dir);
    const f = join(dir, "my plugin");
    // Control: run.mjs itself prints the notice when the variable reaches it.
    const direct = spawnSync(process.execPath, [join(f, "sdk/run.mjs"), ".", "search", "x"], { cwd: f, encoding: "utf8", env: { ...process.env, KINO_SDK_NO_SANDBOX: "1" } });
    assert.match(direct.stdout + direct.stderr, /running without the sandbox/);
    const r = await tool("kino_run").handler({ folder: f, fn: "search", args: ["x"], env: { KINO_LANG: "es", KINO_SDK_NO_SANDBOX: "1" } });
    assert.match(r.text, /^kit: plugin's own sdk\//);
    assert.doesNotMatch(r.text, /running without the sandbox/);
  });
});
