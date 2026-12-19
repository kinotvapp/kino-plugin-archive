import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitTools } from "../mcp/tools-kit.mjs";
import { readTools } from "../mcp/tools-read.mjs";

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

// kino_push: a fake kit (sdk/validate.mjs marks it the plugin's own) whose dev.mjs echoes its argv, so no adb or device is involved.
const push = (a) => tool("kino_push").handler(a);
function fakeKit(dir, devSource) {
  mkdirSync(join(dir, "sdk"), { recursive: true });
  writeFileSync(join(dir, "sdk/validate.mjs"), "");
  if (devSource !== undefined) writeFileSync(join(dir, "sdk/dev.mjs"), devSource);
}
const ECHO = 'console.log("ARGV " + JSON.stringify(process.argv.slice(2))); console.log("installed"); process.exitCode = Number(process.env.FAKE_EXIT || 0);';
const argvOf = (r) => JSON.parse(/ARGV (.*)/.exec(r.text)[1]);

test("push is the ninth tool and offers no --watch, --build or --adb", () => {
  assert.equal(readTools.length + kitTools.length, 9);
  assert.deepEqual(Object.keys(tool("kino_push").inputSchema.properties).sort(), ["dest", "device", "folder", "package", "play"]);
  assert.match(tool("kino_push").description, /node sdk\/dev\.mjs push --watch/);
});

test("push passes only the given options to dev.mjs, in the plugin's own kit", async () => {
  await withTmp(async (dir) => {
    fakeKit(dir, ECHO);
    const r = await push({ folder: dir });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /^kit: plugin's own sdk\//);
    assert.deepEqual(argvOf(r), ["push", "."]);
    assert.deepEqual(argvOf(await push({ folder: dir, device: "R5CT1", package: "com.arkiv.player.light.debug", dest: "download" })),
      ["push", ".", "--device", "R5CT1", "--package", "com.arkiv.player.light.debug", "--dest", "download"]);
    assert.deepEqual(argvOf(await push({ folder: dir, play: true })), ["push", ".", "--play"]);
  });
});

test("push passes extra properties nowhere: watch, build and adb are ignored", async () => {
  await withTmp(async (dir) => {
    fakeKit(dir, ECHO);
    const r = await push({ folder: dir, watch: true, build: "rm -rf /", adb: "evil" });
    assert.deepEqual(argvOf(r), ["push", "."]);
  });
});

test("push refuses bad values before running anything", async () => {
  await withTmp(async (dir) => {
    fakeKit(dir, ECHO);
    for (const bad of [{ device: "--watch" }, { device: "a\nb" }, { dest: "--adb" }, { dest: "sdcard" }, { package: "-x.y" }, { package: "nodots" }, { package: "a.b c" }, { package: "a.b", play: true }, { play: "yes" }, { device: 5 }]) {
      const r = await push({ folder: dir, ...bad });
      assert.equal(r.isError, true, JSON.stringify(bad));
      assert.doesNotMatch(r.text, /ARGV/);
    }
    assert.equal((await push({ folder: "--watch" })).isError, true);
    assert.equal((await push({})).isError, true);
  });
});

test("push says to update sdk/ when the kit has no dev.mjs", async () => {
  await withTmp(async (dir) => {
    fakeKit(dir);
    const r = await push({ folder: dir });
    assert.equal(r.isError, true);
    assert.match(r.text, /Update sdk\/ from kinotvapp\/kino-plugin-sdk/);
  });
});

test("push is isError when dev.mjs exits non-zero and keeps its result line", async () => {
  await withTmp(async (dir) => {
    fakeKit(dir, 'console.log("refused: bad signature"); process.exitCode = 1;');
    const r = await push({ folder: dir });
    assert.equal(r.isError, true);
    assert.match(r.text, /refused: bad signature/);
  });
});

test("create_plugin exposes kind game and with rigid/raycast, and passes them to init", async () => {
  const props = tool("kino_create_plugin").inputSchema.properties;
  assert.ok(props.kind.enum.includes("game"));
  assert.match(tool("kino_create_plugin").description, /Kino Games/);
  const { initFlags } = await import("../mcp/tools-kit.mjs");
  assert.deepEqual(initFlags({ kind: "game", with: ["rigid", "raycast"] }), ["--kind", "game", "--with", "rigid,raycast"]);
  await withTmp(async (dir) => {
    const r = await create(dir, { kind: "game", with: ["rigid"] });
    assert.ok(existsSync(join(dir, "my plugin", "game", "kit", "rigid.mjs")), r.text);
    assert.ok(!existsSync(join(dir, "my plugin", "game", "kit", "raycast.mjs")));
    assert.ok(JSON.parse(readFileSync(join(dir, "my plugin", "kino-plugin.json"), "utf8")).screen.web);
  });
});
