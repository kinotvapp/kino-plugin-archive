#!/usr/bin/env node
// Lists game/ into screen.web.files of kino-plugin.json (path, bytes, sha256) so nobody writes a hash by hand.
//   node sdk/game/build-files.mjs <pluginDir> [--entry game/index.html] [--inline] [--sign <author-key.pem> --repo owner/repo]
// Every folder packs/<id>/ becomes a downloadable pack in screen.web.packs (id, title, prefetch of the manifest are kept).
// By default the list goes to kino-files.json (next to the manifest, which keeps only its path, size and hash as screen.web.index:
// the manifest is capped at 16 KB); --inline keeps the files in the manifest, fine for a small game.
// With --sign the manifest is signed as v2 (the signature covers these files): sign again after any change to a web file.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contract } from "../contract.mjs";
import { fingerprint, signEntry } from "../seal.mjs";
import { INDEX_FILE, INDEX_MAX_BYTES, PACK_LIMITS, resolvedListProblems } from "../packs-limits.mjs";

const W = contract.manifest.screen.web;
const SEGMENT = /^[A-Za-z0-9._-]+$/;
/** Documentation next to the game is never shipped: it is skipped, not refused (every other extension must be allowed). */
const SKIPPED = new Set(["md"]);

function walk(root, rel, out) {
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (statSync(join(root, path)).isDirectory()) walk(root, path, out);
    else out.push(path);
  }
}

/** [bytes] of [rel] as `{ path, bytes, sha256 }`, named [shown] in messages; null for skipped docs; throws on a refusal. */
function describe(rel, shown, bytes) {
  const ext = rel.includes(".") ? rel.slice(rel.lastIndexOf(".") + 1).toLowerCase() : "";
  if (SKIPPED.has(ext)) return null;
  if (!rel.split("/").every((s) => SEGMENT.test(s))) throw new Error(`${shown}: names may use only letters, digits, "." "_" and "-" (rename it)`);
  if (!W.extensions.includes(ext)) throw new Error(`${shown}: the extension ".${ext}" is not allowed (${W.extensions.join(", ")}); remove the file`);
  if (bytes.length === 0) throw new Error(`${shown}: the file is empty`);
  if (bytes.length > W.maxFileBytes) throw new Error(`${shown}: ${bytes.length} bytes is over the ${W.maxFileBytes} bytes a file may have`);
  return { path: rel, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * The `screen.web.packs` of [pluginDir]: one pack per folder packs/<id>/, sorted by id, files relative to the folder.
 * [existing] (the manifest's current packs) lends its title and prefetch; a new folder gets `{ es: id, en: id }` and "none".
 */
export function buildPacks(pluginDir, existing = [], { limits = PACK_LIMITS } = {}) {
  const root = resolve(pluginDir), ids = [];
  try { for (const n of readdirSync(join(root, "packs")).sort()) if (statSync(join(root, "packs", n)).isDirectory()) ids.push(n); } catch { return []; }
  if (ids.length > limits.maxPacks) throw new Error(`${ids.length} packs is over the ${limits.maxPacks} packs a game may have`);
  let all = 0;
  const packs = ids.map((id) => {
    if (!limits.idPattern.test(id)) throw new Error(`packs/${id}: a pack id may use only ${limits.idText} (rename the folder)`);
    const paths = [], files = [], seen = new Set();
    walk(root, `packs/${id}`, paths);
    let total = 0;
    for (const full of paths.sort()) {
      const rel = full.slice(`packs/${id}/`.length);
      const f = describe(rel, full, readFileSync(join(root, full)));
      if (!f) continue;
      if (seen.has(rel.toLowerCase())) throw new Error(`${full}: another file differs only in upper/lower case`);
      seen.add(rel.toLowerCase());
      total += f.bytes;
      files.push(f);
    }
    if (files.length === 0) throw new Error(`packs/${id}: the pack has no files`);
    if (total > limits.maxPackBytes) throw new Error(`pack ${id}: ${total} bytes is over the ${limits.maxPackBytes} bytes a pack may have`);
    all += total;
    const prev = (Array.isArray(existing) ? existing : []).find((p) => p?.id === id);
    return { id, title: prev?.title ?? { es: id, en: id }, prefetch: prev?.prefetch ?? "none", files };
  });
  if (all > limits.maxTotalBytes) throw new Error(`${all} bytes in all packs is over the ${limits.maxTotalBytes} bytes a plugin may have`);
  return packs;
}

/** The `screen.web.files` of [pluginDir]: every file under game/, sorted, `{ path, bytes, sha256 }`; throws a clear message on a refusal. */
export function buildFiles(pluginDir, { entry = "game/index.html" } = {}) {
  const root = resolve(pluginDir), paths = [];
  try { walk(root, "game", paths); } catch { throw new Error(`no game/ folder in ${root}`); }
  const files = [], seen = new Set();
  let total = 0;
  for (const path of paths.sort()) {
    const f = describe(path, path, readFileSync(join(root, path)));
    if (!f) continue;
    if (seen.has(path.toLowerCase())) throw new Error(`${path}: another file differs only in upper/lower case`);
    seen.add(path.toLowerCase());
    total += f.bytes;
    files.push(f);
  }
  if (files.length > W.maxFiles) throw new Error(`${files.length} files is over the ${W.maxFiles} a game may have`);
  if (total > W.maxTotalBytes) throw new Error(`${total} bytes in total is over the ${W.maxTotalBytes} bytes a game may have`);
  if (!files.some((f) => f.path === entry)) throw new Error(`the entry ${entry} is not among the files of game/`);
  return files;
}

/** Lists game/ and packs/ into [web] (the manifest's screen.web): the index file + `index` by default, inline `files`/`packs[].files` with [inline]. Returns the file count. */
export function writeFilesList(dir, web, { inline = false, entry } = {}) {
  const files = buildFiles(dir, { entry: entry ?? web.entry }), packs = buildPacks(dir, web.packs);
  const clash = resolvedListProblems(files, packs);
  if (clash.length) throw new Error(clash[0]);
  if (inline) {
    web.files = files;
    delete web.index;
    if (existsSync(join(resolve(dir), INDEX_FILE))) rmSync(join(resolve(dir), INDEX_FILE));
    if (packs.length) web.packs = packs; else delete web.packs;
  } else {
    const text = JSON.stringify({ files, packs: Object.fromEntries(packs.map((p) => [p.id, p.files])) }, null, 2) + "\n";
    if (Buffer.byteLength(text) > INDEX_MAX_BYTES) throw new Error(`kino-files.json would be ${Buffer.byteLength(text)} bytes, over the ${INDEX_MAX_BYTES} bytes Kino accepts`);
    writeFileSync(join(resolve(dir), INDEX_FILE), text);
    web.index = { path: INDEX_FILE, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text, "utf8").digest("hex") };
    delete web.files;
    if (packs.length) web.packs = packs.map(({ id, title, prefetch }) => ({ id, title, prefetch })); else delete web.packs;
  }
  return files.length + packs.reduce((n, p) => n + p.files.length, 0);
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i === -1 ? undefined : argv[i + 1]; };
  const dir = argv[0];
  if (!dir || dir.startsWith("-")) {
    console.error("usage: node sdk/game/build-files.mjs <pluginDir> [--entry game/index.html] [--inline] [--sign <author-key.pem> --repo owner/repo]");
    return 2;
  }
  try {
    const manifestFile = join(resolve(dir), "kino-plugin.json");
    const m = JSON.parse(readFileSync(manifestFile, "utf8"));
    if (!m.screen?.web) throw new Error(`${manifestFile} has no screen.web block`);
    const keyFile = opt("--sign");
    if (argv.includes("--sign") && (!keyFile || keyFile.startsWith("--") || !opt("--repo"))) throw new Error("--sign needs the author key file and --repo owner/repo");
    const count = writeFilesList(dir, m.screen.web, { inline: argv.includes("--inline"), entry: opt("--entry") });
    delete m.signature;
    if (keyFile) {
      m.signature = signEntry(readFileSync(join(resolve(dir), m.entry)), opt("--repo"), m.id, m.version, readFileSync(keyFile, "utf8"), m, (f) => readFileSync(join(resolve(dir), f), "utf8"));
      console.error(`signed v2 with key ${fingerprint(Buffer.from(m.signature.authorKey, "hex"))}`);
    }
    writeFileSync(manifestFile, JSON.stringify(m, null, 2) + "\n");
    console.error(`${count} files listed in ${argv.includes("--inline") ? manifestFile : INDEX_FILE}`);
    return 0;
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
