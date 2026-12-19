// init --kind game + game/build-files.mjs: the starter template, automatic file hashes, v2 signing, validate's screen.web checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scaffold } from "../init.mjs";
import { validate } from "../validate.mjs";
import { buildFiles } from "../game/build-files.mjs";
import { generateAuthorKey, verifyEntry } from "../seal.mjs";

const NEEDS_KINO_REPO = "needs files of the Kino repo that this template does not have";
const SDK = join(dirname(fileURLToPath(import.meta.url)), "..");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const fresh = (name = "mi-juego") => {
  const root = mkdtempSync(join(tmpdir(), "kino-game-"));
  const dir = join(root, name);
  scaffold(dir, { kind: "game" });
  return { root, dir };
};
const indexOf = (dir) => JSON.parse(readFileSync(join(dir, manifestOf(dir).screen.web.index.path), "utf8"));
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, "kino-plugin.json"), "utf8"));

test("init --kind game writes a folder validate accepts, with the kit inside and no network host", async () => {
  const { root, dir } = fresh();
  try {
    const m = manifestOf(dir);
    assert.equal(m.apiVersion, 41);
    assert.deepEqual(m.capabilities, ["screen"]);
    assert.deepEqual(m.categories, ["games"]);
    assert.deepEqual(m.hosts, []);
    assert.equal(m.screen.web.entry, "game/index.html");
    assert.equal(m.screen.web.orientation, "any");
    assert.equal(m.screen.web.offline, true);
    for (const f of ["game/index.html", "game/main.js", "game/kit/index.mjs", "game/kit/engine.mjs", "game/sprites/README.md", "game/sprites/box.png", "plugin.js", "README.md", "package.json"]) assert.ok(existsSync(join(dir, f)), f);
    assert.ok(!existsSync(join(dir, "game/kit/build-files.mjs")), "the build tool is not shipped to the page");
    assert.ok(!existsSync(join(dir, "game/kit/pack-atlas.mjs")) && existsSync(join(dir, "game/kit/debug.mjs")), "the atlas packer is a tool, the debug module ships");
    assert.equal(m.screen.web.files, undefined, "the template uses the files index");
    assert.equal(m.screen.web.index.path, "kino-files.json");
    assert.ok(existsSync(join(dir, "kino-files.json")));
    assert.ok(indexOf(dir).files.some((f) => f.path === "game/index.html"));
    assert.ok(indexOf(dir).files.every((f) => !f.path.endsWith(".md")), "README.md of sprites is not an allowed extension and is not listed");
    const r = await validate(dir);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.warnings ?? [], [], "no placeholder-host warning");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("buildFiles hashes match crypto sha256, sorted, and a changed sprite changes only its entry", () => {
  const { root, dir } = fresh();
  try {
    const a = buildFiles(dir);
    assert.deepEqual(a.map((f) => f.path), [...a.map((f) => f.path)].sort());
    for (const f of a) {
      const b = readFileSync(join(dir, f.path));
      assert.equal(f.bytes, b.length);
      assert.equal(f.sha256, sha(b));
    }
    writeFileSync(join(dir, "game/sprites/box.png"), Buffer.from("different png bytes"));
    const b = buildFiles(dir);
    const diff = b.filter((f, i) => JSON.stringify(f) !== JSON.stringify(a[i]));
    assert.deepEqual(diff.map((f) => f.path), ["game/sprites/box.png"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a disallowed extension, an empty file and an over-limit total are refused with a clear message", () => {
  const { root, dir } = fresh();
  try {
    writeFileSync(join(dir, "game/evil.exe"), "x");
    assert.throws(() => buildFiles(dir), /game\/evil\.exe.*extension/);
    rmSync(join(dir, "game/evil.exe"));
    writeFileSync(join(dir, "game/empty.txt"), "");
    assert.throws(() => buildFiles(dir), /game\/empty\.txt.*empty/);
    rmSync(join(dir, "game/empty.txt"));
    writeFileSync(join(dir, "game/big.json"), Buffer.alloc(64000001, 97));
    assert.throws(() => buildFiles(dir), /game\/big\.json.*64000000/);
    rmSync(join(dir, "game/big.json"));
    mkdirSync(join(dir, "game/data"));
    for (let i = 0; i < 3; i++) writeFileSync(join(dir, `game/data/p${i}.json`), Buffer.alloc(43000000, 97));
    assert.throws(() => buildFiles(dir), /128000000/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a missing entry and a bad file name are refused", () => {
  const { root, dir } = fresh();
  try {
    assert.throws(() => buildFiles(dir, { entry: "game/nope.html" }), /entry/);
    writeFileSync(join(dir, "game/bad name.png"), "x");
    assert.throws(() => buildFiles(dir), /bad name\.png/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the CLI writes files into the manifest and --sign signs v2 so verifyEntry accepts it", () => {
  const { root, dir } = fresh();
  try {
    const key = generateAuthorKey();
    writeFileSync(join(dir, "author.pem"), key.pem);
    const run = (...args) => spawnSync(process.execPath, [join(SDK, "game", "build-files.mjs"), dir, ...args], { encoding: "utf8" });
    let r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(indexOf(dir).files, buildFiles(dir));
    r = run("--sign", join(dir, "author.pem"), "--repo", "owner/repo");
    assert.equal(r.status, 0, r.stderr);
    const m = manifestOf(dir);
    assert.ok(verifyEntry(m.signature, readFileSync(join(dir, "plugin.js")), "owner/repo", m.id, m.version, m, (f) => readFileSync(join(dir, f), "utf8")));
    // signed with the files: a changed sprite without re-signing no longer verifies
    writeFileSync(join(dir, "game/sprites/box.png"), "changed");
    const read = (f) => readFileSync(join(dir, f), "utf8");
    assert.ok(verifyEntry(m.signature, readFileSync(join(dir, "plugin.js")), "owner/repo", m.id, m.version, m, read));
    assert.equal(run().status, 0); // rebuilt index with the changed sprite
    assert.ok(!verifyEntry(m.signature, readFileSync(join(dir, "plugin.js")), "owner/repo", m.id, m.version, m, read), "a changed index breaks the signature");
    assert.notEqual(run("--sign", join(dir, "author.pem")).status, 0, "--sign needs --repo");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("validate reports a declared web file that is missing, changed or undeclared-entry", async () => {
  const { root, dir } = fresh();
  try {
    const mf = join(dir, "kino-plugin.json");
    writeFileSync(join(dir, "game/main.js"), readFileSync(join(dir, "game/main.js"), "utf8") + "\n// edited\n");
    let r = await validate(dir);
    assert.ok(r.problems.some((p) => /game\/main\.js/.test(p) && /sha256|hash/i.test(p)), r.problems.join("|"));
    buildAgain(dir);
    rmSync(join(dir, "game/sprites/box.png"));
    r = await validate(dir);
    assert.ok(r.problems.some((p) => /game\/sprites\/box\.png/.test(p) && /not found|missing/i.test(p)), r.problems.join("|"));
    const m = manifestOf(dir);
    m.screen.web.entry = "game/other.html";
    writeFileSync(mf, JSON.stringify(m));
    r = await validate(dir);
    assert.ok(r.problems.some((p) => /entry/.test(p)), r.problems.join("|"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function buildAgain(dir) {
  const r = spawnSync(process.execPath, [join(SDK, "game", "build-files.mjs"), dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

test("an engine's .data, .wad and .pck files build and validate, and a 64 MB file is within the cap", async () => {
  const { root, dir } = fresh();
  try {
    writeFileSync(join(dir, "game/engine.data"), Buffer.alloc(64000000, 1));
    writeFileSync(join(dir, "game/doom1.wad"), "IWAD");
    writeFileSync(join(dir, "game/game.pck"), "GDPC");
    const paths = buildFiles(dir).map((f) => f.path);
    for (const p of ["game/engine.data", "game/doom1.wad", "game/game.pck"]) assert.ok(paths.includes(p), p);
    buildAgain(dir);
    const r = await validate(dir);
    assert.deepEqual(r.problems, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("buildFiles accepts BMFont .fnt and .xml files", () => {
  const { root, dir } = fresh();
  try {
    writeFileSync(join(dir, "game/font.fnt"), "info face=x\n");
    writeFileSync(join(dir, "game/font.xml"), "<font/>");
    const paths = buildFiles(dir).map((f) => f.path);
    assert.ok(paths.includes("game/font.fnt") && paths.includes("game/font.xml"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the game's plugin.js has a web_hello export the page can call with kino.script.call", async () => {
  const { root, dir } = fresh();
  try {
    const plugin = await import(`file://${join(dir, "plugin.js").replace(/\\/g, "/")}`);
    assert.equal(typeof plugin.web_hello, "function");
    assert.deepEqual(await plugin.web_hello({ name: "Ana" }, { action: true }), { text: "Hola, Ana", action: true });
    assert.deepEqual(await plugin.web_hello(null, { action: false }), { text: "Hola", action: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the game scaffold uses a contract icon, takes its menu label from --name, and the CLI says how to build it", { skip: NEEDS_KINO_REPO }, async () => {
  const { root, dir } = fresh();
  try {
    const icons = JSON.parse(readFileSync(join(SDK, "..", "..", "docs", "plugins", "contract.json"), "utf8")).manifest.panel.icons;
    assert.ok(icons.includes(manifestOf(dir).screen.icon), manifestOf(dir).screen.icon);
    assert.ok(!(await validate(dir)).notes.some((n) => /screen\.icon/.test(n)));
    const named = join(root, "named");
    scaffold(named, { kind: "game", name: "Space Run: the long title" });
    assert.equal(manifestOf(named).screen.label, "Space Run: the long ");
    assert.equal(manifestOf(named).screen.labelEn, "Space Run: the long ");
    const r = spawnSync(process.execPath, [join(SDK, "init.mjs"), join(root, "cli"), "--kind", "game"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /npm run build/);
    assert.doesNotMatch(r.stderr, /test\/plugin\.test\.mjs/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("validate warns that a web game's saves in the storageLarge store never sync, and sends a web consumer to its page, not screenEvent", { skip: NEEDS_KINO_REPO }, async () => {
  const { root, dir } = fresh();
  try {
    const m = manifestOf(dir);
    m.capabilities = ["screen", "storageLarge"];
    m.hosts = ["example.org"];
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m, null, 2));
    const r = await validate(dir);
    assert.ok(r.warnings.some((w) => /storageLarge/.test(w) && /sync/.test(w)), r.warnings.join("|"));
    const consumer = await validate(join(SDK, "..", "..", "docs", "plugins", "fixtures", "protocol", "web-consumer"));
    const note = consumer.notes.find((n) => n.startsWith("consumes:"));
    assert.ok(note && !/screenEvent/.test(note) && /page/.test(note), note);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("validate mirrors Kino's path rules: a path over 200 characters and an entry differing only in case are refused", async () => {
  const { relPathOk } = await import("../packs-limits.mjs");
  assert.equal(relPathOk("game/" + "a".repeat(190) + ".png"), true);
  assert.equal(relPathOk("game/" + "a".repeat(192) + ".png"), false);
  const { root, dir } = fresh();
  try {
    execBuild(dir, "--inline");
    const m = manifestOf(dir);
    m.screen.web.entry = "game/Index.html";
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m, null, 2));
    const r = await validate(dir);
    assert.ok(r.problems.some((p) => /screen\.web\.entry/.test(p)), r.problems.join("|"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function execBuild(dir, ...args) {
  const r = spawnSync(process.execPath, [join(SDK, "game", "build-files.mjs"), dir, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}
