import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scaffold } from "../init.mjs";
import { validate } from "../validate.mjs";
import { buildFiles, buildPacks, writeFilesList } from "../game/build-files.mjs";
import { PACK_LIMITS, resolvedListProblems } from "../packs-limits.mjs";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { filesDigest, generateAuthorKey, signEntry, verifyEntry, webFilesOf } from "../seal.mjs";
import { awaitPack, packProgress, loadPackAssets } from "../game/packs.mjs";
import * as kit from "../game/index.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const H = (c) => c.repeat(64);
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), "kino-packs-"));
  const dir = join(root, "mi-juego");
  scaffold(dir, { kind: "game" });
  return { root, dir };
};
const put = (dir, rel, data) => { const f = join(dir, rel); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, data); };
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, "kino-plugin.json"), "utf8"));
const withPacks = (dir, packs) => { const m = manifestOf(dir); m.screen.web.packs = packs; writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m, null, 2)); };

// ---------- seal ----------
const BASE = { id: "demo", version: "1.0.0", apiVersion: 41, entry: "plugin.js", screen: { web: { entry: "game/index.html", files: [{ path: "game/index.html", bytes: 10, sha256: H("a") }], packs: [
  { id: "ch2", title: { es: "a", en: "a" }, prefetch: "none", files: [{ path: "b.json", bytes: 5, sha256: H("c") }, { path: "a.json", bytes: 6, sha256: H("d") }] }] } } };

test("webFilesOf adds pack files as packs/<id>/<path>, and filesDigest ignores declaration order", () => {
  const all = webFilesOf(BASE);
  assert.deepEqual(all.map((f) => f.path), ["game/index.html", "packs/ch2/b.json", "packs/ch2/a.json"]);
  const expected = sha(`game/index.html\n10\n${H("a")}\npacks/ch2/a.json\n6\n${H("d")}\npacks/ch2/b.json\n5\n${H("c")}\n`);
  assert.equal(filesDigest(all), expected);
  assert.equal(filesDigest([...all].reverse()), expected);
});

test("a changed pack file breaks the signature; a manifest without packs is unchanged", () => {
  const { pem } = generateAuthorKey();
  const script = Buffer.from("x");
  const sig = signEntry(script, "o/r", "demo", "1.0.0", pem, BASE);
  assert.ok(verifyEntry(sig, script, "o/r", "demo", "1.0.0", BASE));
  const changed = structuredClone(BASE);
  changed.screen.web.packs[0].files[0].sha256 = H("e");
  assert.ok(!verifyEntry(sig, script, "o/r", "demo", "1.0.0", changed));
  const none = structuredClone(BASE); delete none.screen.web.packs;
  assert.deepEqual(webFilesOf(none), none.screen.web.files);
});

// ---------- build-files ----------
test("buildPacks lists packs/<id>/ folders, keeping id/title/prefetch and defaulting new ones", () => {
  const { root, dir } = fresh();
  try {
    put(dir, "packs/ch1/level1.json", "{}"); put(dir, "packs/ch1/art/a.png", "png"); put(dir, "packs/ch1/notes.md", "skip");
    put(dir, "packs/ch2/l.json", "{}");
    const packs = buildPacks(dir, [{ id: "ch1", title: { es: "Uno", en: "One" }, prefetch: "wifi", files: [] }, { id: "gone", title: { es: "x", en: "x" }, prefetch: "none", files: [] }]);
    assert.deepEqual(packs.map((p) => p.id), ["ch1", "ch2"]);
    assert.deepEqual(packs[0].title, { es: "Uno", en: "One" });
    assert.equal(packs[0].prefetch, "wifi");
    assert.deepEqual(packs[0].files.map((f) => f.path), ["art/a.png", "level1.json"]);
    assert.equal(packs[0].files[1].sha256, sha("{}"));
    assert.deepEqual(packs[1], { id: "ch2", title: { es: "ch2", en: "ch2" }, prefetch: "none", files: [{ path: "l.json", bytes: 2, sha256: sha("{}") }] });
    assert.deepEqual(buildFiles(dir).filter((f) => f.path.startsWith("packs/")), [], "game files do not include packs");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("buildPacks refuses bad ids, extensions, empty files and over-cap packs", () => {
  const { root, dir } = fresh();
  try {
    put(dir, "packs/Bad_Id/a.json", "{}");
    assert.throws(() => buildPacks(dir, []), /Bad_Id.*a-z/);
    rmSync(join(dir, "packs"), { recursive: true });
    put(dir, "packs/ch1/x.exe", "x");
    assert.throws(() => buildPacks(dir, []), /packs\/ch1\/x\.exe.*extension/);
    rmSync(join(dir, "packs"), { recursive: true });
    put(dir, "packs/ch1/e.json", "");
    assert.throws(() => buildPacks(dir, []), /e\.json.*empty/);
    rmSync(join(dir, "packs"), { recursive: true });
    put(dir, "packs/ch1/a.json", "{}");
    assert.throws(() => buildPacks(dir, [], { limits: { ...PACK_LIMITS, maxPackBytes: 1 } }), /ch1.*1 bytes/);
    assert.throws(() => buildPacks(dir, [], { limits: { ...PACK_LIMITS, maxTotalBytes: 1 } }), /plugin/);
    assert.throws(() => buildPacks(dir, [], { limits: { ...PACK_LIMITS, maxPacks: 0 } }), /packs/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("3D model and texture files (glb gltf bin ktx2 hdr) are listed in the game and in packs", () => {
  const { root, dir } = fresh();
  try {
    const exts = ["glb", "gltf", "bin", "ktx2", "hdr"];
    for (const e of exts) { put(dir, `game/m.${e}`, "x"); put(dir, `packs/ch1/m.${e}`, "x"); }
    const listed = buildFiles(dir).map((f) => f.path);
    for (const e of exts) assert.ok(listed.includes(`game/m.${e}`), e);
    assert.deepEqual(buildPacks(dir, [])[0].files.map((f) => f.path), exts.map((e) => `m.${e}`).sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- validate ----------
test("validate accepts a built pack and names each problem otherwise", async () => {
  const { root, dir } = fresh();
  try {
    put(dir, "packs/ch1/l.json", "{}");
    const m0 = manifestOf(dir); delete m0.screen.web.index; writeFilesList(dir, m0.screen.web, { inline: true });
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m0));
    assert.deepEqual((await validate(dir)).problems, []);
    const good = manifestOf(dir).screen.web.packs;
    const run = async (packs) => { withPacks(dir, packs); return (await validate(dir)).problems.join("\n"); };
    const p = (o) => [{ ...good[0], ...o }];
    assert.match(await run(p({ id: "Ch_1" })), /screen\.web\.packs.*"Ch_1".*a-z0-9-/);
    assert.match(await run(p({ prefetch: "sometimes" })), /prefetch.*none, wifi, always/);
    assert.match(await run([good[0], good[0]]), /listed twice/);
    assert.match(await run(p({ files: [{ ...good[0].files[0], sha256: H("0") }] })), /packs\/ch1\/l\.json.*differs/);
    assert.match(await run(p({ files: [{ path: "nope.json", bytes: 1, sha256: H("0") }] })), /packs\/ch1\/nope\.json.*not found/);
    assert.match(await run(p({ files: [] })), /ch1.*no files/);
    assert.match(await run(p({ title: "x" })), /title/);
    assert.match(await run(Array.from({ length: 33 }, (_, i) => ({ ...good[0], id: `c${i}`, files: [] }))), /33 packs.*32/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- page helpers ----------
function fakeKino(initial = [{ id: "ch1", title: { es: "Uno", en: "One" }, bytes: 100, state: "absent", progress: 0 }]) {
  const list = initial.map((p) => ({ ...p })), cbs = new Set(), calls = [];
  const emit = (id, state, progress = 0) => { const e = list.find((p) => p.id === id); if (e) Object.assign(e, { state, progress }); for (const cb of [...cbs]) cb({ id, state, progress }); };
  return { calls, emit, cbs, packs: {
    list: async () => list.map((p) => ({ ...p })),
    download: async (id, o) => { calls.push(["download", id, o]); },
    cancel: async (id) => { calls.push(["cancel", id]); },
    remove: async (id) => { calls.push(["remove", id]); },
    on: (cb) => { cbs.add(cb); return () => cbs.delete(cb); },
  } };
}
const tick = () => new Promise((r) => setImmediate(r));

test("awaitPack downloads, reports progress, resolves on ready and unsubscribes", async () => {
  const k = fakeKino(); const seen = [];
  const p = awaitPack("ch1", { kino: k, onProgress: (x) => seen.push(x) });
  await tick();
  assert.deepEqual(k.calls, [["download", "ch1", { background: false }]]);
  k.emit("other", "downloading", 0.9); k.emit("ch1", "downloading", 0.25); k.emit("ch1", "downloading", 0.5); k.emit("ch1", "ready", 1);
  await p;
  assert.deepEqual(seen, [0.25, 0.5, 1]);
  assert.equal(k.cbs.size, 0);
});

test("awaitPack resolves at once for a ready pack, rejects on failed, unknown, and when download is off", async () => {
  const ready = fakeKino([{ id: "ch1", bytes: 1, state: "ready", progress: 1 }]);
  await awaitPack("ch1", { kino: ready });
  assert.deepEqual(ready.calls, []);
  assert.equal(ready.cbs.size, 0);
  const k = fakeKino(); const p = awaitPack("ch1", { kino: k }); await tick();
  k.emit("ch1", "failed"); await assert.rejects(p, /ch1.*failed/); assert.equal(k.cbs.size, 0);
  await assert.rejects(awaitPack("zz", { kino: fakeKino() }), /unknown pack "zz"/);
  const off = fakeKino(); const q = awaitPack("ch1", { kino: off, download: false }); await tick();
  assert.deepEqual(off.calls, []);
  off.emit("ch1", "ready", 1); await q;
});

test("awaitPack retries a failed pack when download is on", async () => {
  const k = fakeKino([{ id: "ch1", bytes: 1, state: "failed", progress: 0 }]);
  const p = awaitPack("ch1", { kino: k }); await tick();
  assert.equal(k.calls.length, 1);
  k.emit("ch1", "ready", 1); await p;
});

test("packProgress is a ui panel whose bar and label follow the pack's events, customisable, and dispose unsubscribes", async () => {
  const k = fakeKino();
  const w = packProgress({ id: "ch1", kino: k, width: 300, text: (s, p, title) => `${title.en}:${s}:${Math.round(p * 100)}` });
  await tick();
  const [lab, bar] = w.children;
  assert.equal(w.type, "panel"); assert.equal(bar.type, "bar");
  assert.equal(lab.text, "One:absent:0");
  k.emit("ch1", "downloading", 0.5);
  assert.equal(bar.value, 0.5); assert.equal(lab.text, "One:downloading:50");
  w.dispose(); assert.equal(k.cbs.size, 0);
  k.emit("ch1", "ready", 1); assert.equal(bar.value, 0.5);
});

test("loadPackAssets resolves URLs under /packs/<id>/ for images, sheets and sounds, leaving absolute URLs alone", async () => {
  const seen = [];
  const o = { kino: { app: { ready: async () => {} } }, loadImage: async (u) => { seen.push(u); return { width: 1, height: 1 }; }, loadJson: async (u) => { seen.push(u); return { frames: {} }; } };
  await loadPackAssets({ pack: "ch1", images: { a: "art/a.png", b: "/game/b.png", c: "https://x/y.png" }, sheets: { s: { image: "s.png", grid: { w: 1, h: 1 } } } }, undefined, o).catch(() => {});
  assert.ok(seen.includes("/packs/ch1/art/a.png"));
  assert.ok(seen.includes("/game/b.png"));
  assert.ok(seen.includes("https://x/y.png"));
  assert.ok(seen.includes("/packs/ch1/s.png"));
  assert.throws(() => loadPackAssets({ pack: "Bad/..", images: {} }, undefined, o), /pack id/);
});

test("the index exports the pack helpers", () => {
  for (const n of ["awaitPack", "packProgress", "loadPackAssets"]) assert.equal(typeof kit[n], "function", n);
});

// ---------- files index ----------
const readOf = (dir) => (f) => readFileSync(join(dir, f), "utf8");

test("the default build writes kino-files.json with files and packs, the manifest keeps index plus pack metadata; --inline keeps the old form", async () => {
  const { root, dir } = fresh();
  try {
    put(dir, "packs/ch1/l.json", "{}");
    const m = manifestOf(dir); const web = m.screen.web;
    writeFilesList(dir, web);
    const idx = JSON.parse(readFileSync(join(dir, "kino-files.json"), "utf8"));
    assert.deepEqual(idx.files, buildFiles(dir));
    assert.deepEqual(idx.packs, { ch1: [{ path: "l.json", bytes: 2, sha256: sha("{}") }] });
    assert.equal(web.files, undefined);
    assert.deepEqual(web.packs, [{ id: "ch1", title: { es: "ch1", en: "ch1" }, prefetch: "none" }]);
    const text = readFileSync(join(dir, "kino-files.json"));
    assert.deepEqual(web.index, { path: "kino-files.json", bytes: text.length, sha256: sha(text) });
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m));
    assert.deepEqual((await validate(dir)).problems, []);
    writeFilesList(dir, web, { inline: true });
    assert.equal(web.index, undefined);
    assert.deepEqual(web.files, idx.files);
    assert.deepEqual(web.packs[0].files, idx.packs.ch1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("validate verifies the index file and refuses both forms, neither, a stale or foreign index", async () => {
  const { root, dir } = fresh();
  try {
    put(dir, "packs/ch1/l.json", "{}");
    const m = manifestOf(dir); writeFilesList(dir, m.screen.web);
    const save = (mm) => writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(mm));
    const run = async (mm) => { save(mm); return (await validate(dir)).problems.join("\n"); };
    assert.equal(await run(m), "");
    assert.match(await run({ ...m, screen: { ...m.screen, web: { ...m.screen.web, files: [] } } }), /both index and files/);
    const { index, ...noIndex } = m.screen.web;
    assert.match(await run({ ...m, screen: { ...m.screen, web: noIndex } }), /files is empty/);
    assert.match(await run({ ...m, screen: { ...m.screen, web: { ...m.screen.web, index: { ...index, sha256: H("0") } } } }), /kino-files\.json.*differs/);
    assert.match(await run({ ...m, screen: { ...m.screen, web: { ...m.screen.web, index: { ...index, path: "sub/x.json" } } } }), /index: path/);
    assert.match(await run({ ...m, screen: { ...m.screen, web: { ...m.screen.web, packs: [{ ...m.screen.web.packs[0], files: [] }] } } }), /belong in kino-files\.json/);
    assert.match(await run({ ...m, screen: { ...m.screen, web: { ...m.screen.web, packs: [] } } }), /pack "ch1", which screen\.web\.packs does not declare/);
    // a file changed on disk is found through the index
    save(m); writeFileSync(join(dir, "packs/ch1/l.json"), "{ }");
    assert.match((await validate(dir)).problems.join("\n"), /packs\/ch1\/l\.json.*differs/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("webFilesOf resolves the index: same digest as the inline form, and a changed index breaks the signature", () => {
  const files = [{ path: "game/index.html", bytes: 10, sha256: H("a") }];
  const pf = [{ path: "b.json", bytes: 5, sha256: H("c") }];
  const inline = { id: "demo", version: "1.0.0", apiVersion: 41, screen: { web: { entry: "game/index.html", files, packs: [{ id: "ch2", title: { es: "a", en: "a" }, prefetch: "none", files: pf }] } } };
  const body = JSON.stringify({ files, packs: { ch2: pf } });
  const viaIndex = { ...inline, screen: { web: { entry: "game/index.html", index: { path: "kino-files.json", bytes: body.length, sha256: sha(body) }, packs: [{ id: "ch2", title: { es: "a", en: "a" }, prefetch: "none" }] } } };
  assert.equal(filesDigest(webFilesOf(viaIndex, { readIndex: () => body })), filesDigest(webFilesOf(inline)));
  assert.throws(() => webFilesOf(viaIndex), /readIndex/);
  const { pem } = generateAuthorKey(); const script = Buffer.from("x");
  const sig = signEntry(script, "o/r", "demo", "1.0.0", pem, viaIndex, () => body);
  assert.ok(verifyEntry(sig, script, "o/r", "demo", "1.0.0", viaIndex, () => body));
  assert.ok(verifyEntry(sig, script, "o/r", "demo", "1.0.0", inline), "the inline form of the same list verifies the same signature");
  const other = JSON.stringify({ files, packs: { ch2: [{ ...pf[0], sha256: H("d") }] } });
  assert.ok(!verifyEntry(sig, script, "o/r", "demo", "1.0.0", viaIndex, () => other));
});

// ---------- fix round 1 ----------
const CLI = fileURLToPath(new URL("../game/build-files.mjs", import.meta.url));

test("a signed index-form game validates with its repo, and a stale index is reported", async () => {
  const { root, dir } = fresh();
  try {
    put(dir, "packs/ch1/l.json", "{}");
    const key = generateAuthorKey(); writeFileSync(join(dir, "author.pem"), key.pem);
    const r = spawnSync(process.execPath, [CLI, dir, "--sign", join(dir, "author.pem"), "--repo", "o/r"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const v = await validate(dir, { repo: "o/r" });
    assert.deepEqual(v.problems, []);
    put(dir, "kino-files.json", "{\"files\":[]}");
    assert.ok((await validate(dir, { repo: "o/r" })).problems.length > 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("webFilesOf checks the index bytes and sha256 and fails closed on a malformed web screen", () => {
  const files = [{ path: "game/index.html", bytes: 10, sha256: H("a") }];
  const body = JSON.stringify({ files });
  const ix = { path: "kino-files.json", bytes: Buffer.byteLength(body), sha256: sha(body) };
  const mk = (web) => ({ id: "d", version: "1", apiVersion: 41, screen: { web: { entry: "game/index.html", ...web } } });
  assert.deepEqual(webFilesOf(mk({ index: ix }), { readIndex: () => Buffer.from(body) }), files);
  assert.throws(() => webFilesOf(mk({ index: ix }), { readIndex: () => body + " " }), /differs from screen\.web\.index/);
  assert.throws(() => webFilesOf(mk({ index: { ...ix, sha256: H("0") } }), { readIndex: () => body }), /differs/);
  assert.throws(() => webFilesOf(mk({ index: ix, files }), { readIndex: () => body }), /both index and files/);
  assert.throws(() => webFilesOf(mk({}), {}), /no resolvable file list/);
  assert.throws(() => webFilesOf(mk({ index: "kino-files.json" }), { readIndex: () => body }), /index must be/);
  const { pem } = generateAuthorKey();
  assert.throws(() => signEntry(Buffer.from("x"), "o/r", "demo", "1", pem, mk({})), /no resolvable/);
});

test("the resolved list refuses a game path under packs/ and case-insensitive duplicates across game and pack files", async () => {
  assert.deepEqual(resolvedListProblems([{ path: "game/a.png" }], [{ id: "ch1", files: [{ path: "a.png" }] }]), []);
  assert.match(resolvedListProblems([{ path: "Packs/ch1/x.json" }]).join(), /under packs\//);
  assert.match(resolvedListProblems([{ path: "game/a.png" }, { path: "game/A.PNG" }]).join(), /differs only in upper\/lower case/);
  assert.match(resolvedListProblems([{ path: "packs/ch1/a.json" }], [{ id: "ch1", files: [{ path: "A.json" }] }]).join(), /differs only/);
  const { root, dir } = fresh();
  try {
    const m = manifestOf(dir); delete m.screen.web.index;
    m.screen.web.files = [{ path: "game/index.html", bytes: 1, sha256: H("0") }, { path: "Game/INDEX.html", bytes: 1, sha256: H("0") }];
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m));
    assert.match((await validate(dir)).problems.join("\n"), /differs only in upper\/lower case/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a game path starting with _kino/ (any case) is refused, inline and through the index", async () => {
  assert.match(resolvedListProblems([{ path: "_KINO/img/a.png" }]).join(), /cannot start with _kino\//);
  assert.deepEqual(resolvedListProblems([{ path: "game/_kino/a.png" }]), []);
  const { root, dir } = fresh();
  try {
    put(dir, "_kino/a.png", "png");
    const extra = { path: "_kino/a.png", bytes: 3, sha256: sha(Buffer.from("png")) };
    // Index form (the scaffold's): the file listed in kino-files.json, the index's bytes and sha256 updated.
    const index = JSON.parse(readFileSync(join(dir, "kino-files.json"), "utf8"));
    index.files.push(extra);
    const body = Buffer.from(JSON.stringify(index));
    writeFileSync(join(dir, "kino-files.json"), body);
    const m = manifestOf(dir);
    m.screen.web.index = { ...m.screen.web.index, bytes: body.length, sha256: sha(body) };
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m));
    assert.match((await validate(dir)).problems.join("\n"), /_kino\/a\.png: a game file cannot start with _kino\//);
    // Inline form.
    delete m.screen.web.index;
    m.screen.web.files = index.files;
    writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(m));
    assert.match((await validate(dir)).problems.join("\n"), /_kino\/a\.png: a game file cannot start with _kino\//);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("--inline removes a stale kino-files.json; init never overwrites an existing one", () => {
  const { root, dir } = fresh();
  try {
    assert.ok(existsSync(join(dir, "kino-files.json")));
    const r = spawnSync(process.execPath, [CLI, dir, "--inline"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(join(dir, "kino-files.json")));
    assert.ok(manifestOf(dir).screen.web.files.length > 0);
    writeFileSync(join(dir, "kino-files.json"), "mine");
    scaffold(dir, { kind: "game" });
    assert.equal(readFileSync(join(dir, "kino-files.json"), "utf8"), "mine");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("packProgress's default label follows the device language and unrelated options stay off the panel", async () => {
  const k = fakeKino([{ id: "ch1", title: { es: "Uno", en: "One" }, bytes: 1, state: "absent", progress: 0 }]);
  k.device = { lang: "es" };
  const w = packProgress({ id: "ch1", kino: k, gap: 3, text: undefined });
  await tick();
  assert.equal(w.children[0].text, "Uno 0%");
  k.device.lang = "en";
  k.emit("ch1", "downloading", 0.5);
  assert.equal(w.children[0].text, "One 50%");
  assert.equal(w.gap, 3);
  assert.ok(!("kino" in w) && !("id" in w));
});
