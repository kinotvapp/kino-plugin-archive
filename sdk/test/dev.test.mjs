// node --test plugins/sdk/test/dev.test.mjs
// Plugin developer mode's push (sdk/dev.mjs): its arguments, the adb commands it runs, the file it packs and the debounce.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { adbCommands, buildPluginFile, COMMUNITY_PACKAGE, debounce, parseArgs, PLAY_PACKAGE, pushOnce, remotePath, removesRemote, resultKind, snapshot, zip } from "../dev.mjs";

/** The entries of a ZIP read back through its central directory, as Kino's reader does. */
function unzip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    assert.equal(buf.readUInt16LE(p + 4) >> 8, 0, "made by DOS: never read as a symlink");
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const local = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const body = buf.subarray(local, local + size);
    out.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

test("arguments: defaults, a device, watch, the Play package and the folder", () => {
  assert.deepEqual(
    { ...parseArgs(["push"]), adb: undefined },
    { dir: ".", device: null, watch: false, pkg: COMMUNITY_PACKAGE, dest: "app", build: null, adb: undefined },
  );
  const o = parseArgs(["push", "my-game", "--device", "R58M123", "--watch", "--play", "--dest", "download", "--build", "npm run build"]);
  assert.equal(o.dir, "my-game");
  assert.equal(o.device, "R58M123");
  assert.equal(o.watch, true);
  assert.equal(o.pkg, PLAY_PACKAGE);
  assert.equal(o.dest, "download");
  assert.equal(o.build, "npm run build");
  assert.equal(parseArgs(["push", "--package", "com.example.kino"]).pkg, "com.example.kino");
  for (const bad of [[], ["pull"], ["push", "--device"], ["push", "--dest", "sdcard"], ["push", "--package", "not a package"], ["push", "--nope"]]) {
    assert.throws(() => parseArgs(bad), undefined, bad.join(" "));
  }
});

test("the adb commands: the folder, push, the explicit broadcast to Kino's receiver and the logcat of its tag", () => {
  const remote = remotePath(COMMUNITY_PACKAGE, "demo");
  assert.deepEqual(remote, { dir: "/sdcard/Android/data/com.arkiv.player.light/files", file: "/sdcard/Android/data/com.arkiv.player.light/files/demo.kinoplugin" });
  assert.equal(remotePath(COMMUNITY_PACKAGE, "demo", "download").file, "/sdcard/Download/kino-dev/demo.kinoplugin");
  const c = adbCommands({ serial: "R58M123", pkg: COMMUNITY_PACKAGE, local: "/tmp/demo.kinoplugin", remote: remote.file, token: "ab12", sha256: "f".repeat(64) });
  // adb never makes Kino's own folder: made by the shell, Kino could not enter it (Android 11 and later).
  assert.doesNotMatch(c.folder.join(" "), /mkdir/);
  assert.deepEqual(adbCommands({ pkg: COMMUNITY_PACKAGE, local: "x", remote: "/sdcard/Download/kino-dev/demo.kinoplugin", token: "t", dest: "download" }).folder,
    ["shell", "mkdir -p /sdcard/Download/kino-dev && echo ready; true"]);
  assert.deepEqual(c.push, ["-s", "R58M123", "push", "/tmp/demo.kinoplugin", remote.file]);
  assert.deepEqual(c.broadcast, [
    "-s", "R58M123", "shell", "am", "broadcast", "-a", "com.arkiv.player.DEV_PUSH",
    "-n", "com.arkiv.player.light/com.arkiv.player.devmode.DevPluginReceiver", "-f", "32", "--es", "file", remote.file, "--es", "sha256", "f".repeat(64), "--es", "token", "ab12",
  ]);
  assert.deepEqual(c.logcat, ["-s", "R58M123", "logcat", "-v", "raw", "-s", "KinoDev:I", "-T", "1"]);
  assert.deepEqual(c.remove, ["-s", "R58M123", "shell", "rm", "-f", remote.file]);
  // No serial: adb's only device.
  assert.equal(adbCommands({ pkg: PLAY_PACKAGE, local: "x", remote: "/a/b", token: "t" }).broadcast[0], "shell");
  assert.ok(adbCommands({ pkg: PLAY_PACKAGE, local: "x", remote: "/a/b", token: "t" }).broadcast.includes("app.kinoverse/com.arkiv.player.devmode.DevPluginReceiver"));
});

test("an id Kino would refuse never names a path or an adb argument", () => {
  for (const bad of ["x;rm -rf /", "../etc", "a", "Demo", "a b", "-ab", "a".repeat(41), "dé"]) {
    assert.throws(() => remotePath(COMMUNITY_PACKAGE, bad), /not a plugin id/, bad);
  }
  assert.doesNotThrow(() => remotePath(COMMUNITY_PACKAGE, "my-game-2"));
  const dir = mkdtempSync(join(tmpdir(), "kino-dev-id-"));
  try {
    writeFileSync(join(dir, "plugin.js"), "export {}");
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ id: "x;reboot", name: "X", version: "1.0.0", apiVersion: 1, entry: "plugin.js" }));
    assert.throws(() => buildPluginFile(dir), /not a plugin id/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The names in the pushed file of a screen plugin whose a.ttf and big.ttf exist and gone.ttf does not. */
function pushed(manifest) {
  const dir = mkdtempSync(join(tmpdir(), "kino-dev-font-"));
  try {
    writeFileSync(join(dir, "plugin.js"), "export {}");
    writeFileSync(join(dir, "a.ttf"), Buffer.alloc(10));
    writeFileSync(join(dir, "big.ttf"), Buffer.alloc(300001));
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", entry: "plugin.js", hosts: ["example.com"], capabilities: ["screen"], ...manifest }));
    return [...unzip(buildPluginFile(dir).bytes).keys()].sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const font = (id, path) => ({ id, path, sha256: "a".repeat(64), bytes: 10 });
const bare = ["kino-export.json", "kino-plugin.json", "plugin.js"];

/** A push with a pretended adb: [ready] what the folder check says each time, [lines] Kino's answers in order. What it did, in order. */
async function pretended({ ready, lines, dest = "app" }) {
  const dir = mkdtempSync(join(tmpdir(), "kino-dev-flow-"));
  const did = [], logged = [];
  try {
    writeFileSync(join(dir, "plugin.js"), "export {}");
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", apiVersion: 14, entry: "plugin.js", hosts: ["example.com"], capabilities: ["screen"], screen: { label: "N" } }));
    const exec = (adb, args) => {
      const what = args.includes("push") ? "push" : args.includes("broadcast") ? "ask" : args.includes("rm") ? "remove" : "folder";
      did.push(what);
      return what === "folder" ? (ready.shift() ? "ready\n" : "") : "";
    };
    const kind = await pushOnce({ ...parseArgs(["push", dir]), dest, adb: "no-adb-in-a-test" }, (l) => logged.push(l), { exec, awaitLine: async () => lines.shift() ?? null });
    return { kind, did, logged };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a push goes straight into Kino's own folder; where there is none yet, Kino is asked to make it first", async () => {
  assert.deepEqual(await pretended({ ready: [true], lines: ["[t] installed: demo 1.0.0"] }), { kind: "installed", did: ["folder", "push", "ask"], logged: ["installed: demo 1.0.0"] });
  assert.deepEqual(await pretended({ ready: [false, true], lines: ["[t] refused: not a readable file inside /x", "[t] installed: demo 1.0.0"] }),
    { kind: "installed", did: ["folder", "ask", "folder", "push", "ask"], logged: ["installed: demo 1.0.0"] });
});

test("with no folder and a Kino that makes none (developer mode off), nothing is pushed and its answer is said", async () => {
  const off = await pretended({ ready: [false, false], lines: ["[t] devmode off"] });
  assert.equal(off.kind, "off");
  assert.ok(!off.did.includes("push"));
  assert.deepEqual(off.logged, ["devmode off"]);
  const silent = await pretended({ ready: [false, false], lines: [] });
  assert.equal(silent.kind, "error");
  assert.match(silent.logged[0], /no answer from Kino/);
});

test("the pushed file carries the screen fonts that exist and fit", () => {
  assert.deepEqual(pushed({ apiVersion: 44, screen: { label: "N", fonts: [font("aa", "a.ttf"), font("bb", "big.ttf")] } }), ["a.ttf", ...bare]);
  assert.deepEqual(pushed({ apiVersion: 44, screen: { label: "N", fonts: [font("cc", "gone.ttf")] } }), bare);
});

test("below apiVersion 44 no font is pushed: the app would refuse a file it does not declare", () => {
  assert.deepEqual(pushed({ apiVersion: 43, screen: { label: "N", fonts: [font("aa", "a.ttf")] } }), bare);
});

test("fonts declared only in enhancements[\"44\"] are pushed", () => {
  const enhancements = { 44: { screen: { label: "N", fonts: [font("aa", "./a.ttf")] } } };
  assert.deepEqual(pushed({ apiVersion: 14, screen: { label: "N" }, enhancements }), ["a.ttf", ...bare]);
});

test("--watch compares contents: the same bytes rewritten are no change, a changed byte is", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-dev-snap-"));
  try {
    writeFileSync(join(dir, "plugin.js"), "a");
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", "x.js"), "1");
    const before = snapshot(dir);
    writeFileSync(join(dir, "plugin.js"), "a");
    writeFileSync(join(dir, "node_modules", "x.js"), "2");
    assert.deepEqual(snapshot(dir), before);
    writeFileSync(join(dir, "plugin.js"), "b");
    assert.notDeepEqual(snapshot(dir), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--watch skips a file that vanishes between listing the folder and reading it (an editor's temporary file)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-dev-gone-"));
  try {
    writeFileSync(join(dir, "plugin.js"), "a");
    writeFileSync(join(dir, ".plugin.js.swp"), "tmp");
    const fs = {
      readdirSync: (p) => { const names = readdirSync(p); rmSync(join(dir, ".plugin.js.swp"), { force: true }); return names; },
      statSync, readFileSync,
    };
    const snap = snapshot(dir, fs);
    assert.deepEqual([...snap.keys()], ["plugin.js"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Kino's result lines", () => {
  assert.equal(resultKind("[ab12] installed: demo 1.0.0"), "installed");
  assert.equal(resultKind("needs consent on the device: demo 1.0.0: approve it in Kino on the device"), "consent");
  assert.equal(resultKind("[x] refused: not a readable file"), "refused");
  assert.equal(resultKind("devmode off"), "off");
  assert.equal(resultKind("something else"), null);
  // A push Kino never read or refused leaves its copy on the device: the kit deletes it; one it took is Kino's to delete.
  assert.ok(removesRemote("off") && removesRemote("refused"));
  assert.ok(!removesRemote("installed") && !removesRemote("consent") && !removesRemote("error"));
});

test("the .kinoplugin holds exactly what Kino's export would, each file hashed in kino-export.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-dev-test-"));
  try {
    mkdirSync(join(dir, "game"));
    mkdirSync(join(dir, "packs", "big"), { recursive: true });
    const page = Buffer.from("<!doctype html><title>g</title>"), main = Buffer.from("console.log(1)"), script = Buffer.from("export function screen(){}");
    writeFileSync(join(dir, "game", "index.html"), page);
    writeFileSync(join(dir, "game", "main.js"), main);
    writeFileSync(join(dir, "plugin.js"), script);
    writeFileSync(join(dir, "packs", "big", "level.json"), "{}");
    writeFileSync(join(dir, "README.md"), "not shipped");
    const sha = (b) => createHash("sha256").update(b).digest("hex");
    const index = JSON.stringify({ files: [{ path: "game/index.html", bytes: page.length, sha256: sha(page) }, { path: "game/main.js", bytes: main.length, sha256: sha(main) }], packs: {} });
    writeFileSync(join(dir, "kino-files.json"), index);
    const manifest = { id: "demo", name: "Demo", version: "0.1.0", apiVersion: 41, entry: "plugin.js", screen: { web: { entry: "game/index.html", index: { path: "kino-files.json", bytes: index.length, sha256: sha(index) } } } };
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(manifest));
    const built = buildPluginFile(dir, new Date("2026-12-18T00:00:00Z"));
    assert.equal(built.id, "demo");
    const files = unzip(built.bytes);
    assert.deepEqual([...files.keys()].sort(), ["game/index.html", "game/main.js", "kino-export.json", "kino-files.json", "kino-plugin.json", "plugin.js"]);
    const info = JSON.parse(files.get("kino-export.json").toString("utf8"));
    assert.equal(info.format, 1);
    assert.equal(info.pluginId, "demo");
    assert.equal(info.version, "0.1.0");
    assert.equal(info.originalAddress, null);
    for (const [name, data] of files) if (name !== "kino-export.json") assert.equal(info.files[name], sha(data), name);
    assert.equal(Object.keys(info.files).length, files.size - 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file deflate would shrink past Kino's 200:1 cap is stored, not deflated", () => {
  const big = Buffer.alloc(1 << 20);
  const buf = zip([["a.json", big]]);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.equal(buf.readUInt16LE(buf.readUInt32LE(eocd + 16) + 10), 0, "stored");
  assert.deepEqual(unzip(buf).get("a.json"), big);
});

test("debounce: a burst of saves pushes once, a save during a push pushes once more after it", async () => {
  const pending = [];
  const timers = { setTimeout: (fn) => { pending.push(fn); return pending.length; }, clearTimeout: (id) => { pending[id - 1] = null; } };
  const fire = async () => { const fns = pending.splice(0).filter(Boolean); for (const f of fns) await f(); };
  let runs = 0, release;
  const trigger = debounce(() => { runs++; return new Promise((r) => { release = r; }); }, 400, timers);
  trigger(); trigger(); trigger();
  const first = fire();
  assert.equal(runs, 1, "one push for the burst");
  trigger();
  await fire(); // fires while the first push still runs: queued, not run
  assert.equal(runs, 1);
  release();
  await first;
  assert.equal(pending.filter(Boolean).length, 1, "one more push is scheduled");
  const second = fire();
  assert.equal(runs, 2);
  release();
  await second;
});
