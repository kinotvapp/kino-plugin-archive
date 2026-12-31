#!/usr/bin/env node
// Plugin developer mode: pushes this plugin to a device running Kino over adb, and with --watch on every save.
//   node sdk/dev.mjs push [pluginDir] [--device <serial>] [--watch] [--package <applicationId> | --play] [--dest app|download]
//                         [--build "<command>"] [--adb <path to adb>]
// On the device: Ajustes ▸ Ajustes de todos los perfiles ▸ Plugins ▸ "Modo desarrollador de plugins" on, and adb debugging on.
// It packs the plugin into a .kinoplugin (the files Kino's own export holds; a game's file list is refreshed first, as
// `npm run build` does), pushes it with `adb push`, asks Kino to install it (`am broadcast` with the file's sha256; Kino's receiver
// takes it only from adb, or an app someone granted DUMP with adb, and only with the switch on and the bytes matching that sha256)
// and prints Kino's one result line (logcat tag KinoDev): installed, needs consent on the device, refused: <why>, or devmode off.
import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { contract, validateManifest } from "./contract.mjs";
import { INDEX_FILE } from "./packs-limits.mjs";

/** The community APK's applicationId, and the Play build's. */
export const COMMUNITY_PACKAGE = "com.arkiv.player.light";
export const PLAY_PACKAGE = "app.kinoverse";
export const RECEIVER = "com.arkiv.player.devmode.DevPluginReceiver";
export const ACTION = "com.arkiv.player.DEV_PUSH";
export const LOG_TAG = "KinoDev";
export const DEBOUNCE_MS = 400;
/** Kino's plugin id rule (`ManifestParser.ID`): checked before the id names any path or adb argument. */
export const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const RESULT_TIMEOUT_MS = 60_000;

/** The command line of `node sdk/dev.mjs push ...`; throws a usage message on anything it does not know. */
export function parseArgs(argv) {
  const args = [...argv];
  if (args[0] !== "push") throw new Error("usage: node sdk/dev.mjs push [pluginDir] [--device <serial>] [--watch] [--package <id> | --play] [--dest app|download] [--build \"<command>\"] [--adb <path>]");
  args.shift();
  const o = { dir: ".", device: null, watch: false, pkg: COMMUNITY_PACKAGE, dest: "app", build: null, adb: process.env.ADB || "adb" };
  const value = (flag) => {
    const v = args.shift();
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  let dirSet = false;
  while (args.length) {
    const a = args.shift();
    if (a === "--device" || a === "-s") o.device = value(a);
    else if (a === "--watch") o.watch = true;
    else if (a === "--package") o.pkg = value(a);
    else if (a === "--play") o.pkg = PLAY_PACKAGE;
    else if (a === "--dest") {
      o.dest = value(a);
      if (o.dest !== "app" && o.dest !== "download") throw new Error("--dest is app or download");
    } else if (a === "--build") o.build = value(a);
    else if (a === "--adb") o.adb = value(a);
    else if (!a.startsWith("-") && !dirSet) { o.dir = a; dirSet = true; }
    else throw new Error(`unknown option ${a}`);
  }
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(o.pkg)) throw new Error(`${o.pkg} is not an Android package name`);
  return o;
}

/**
 * Where the file goes on the device. `app` (default): Kino's own external files folder, which Kino reads with no permission; in it and
 * not in a folder of adb's, which on Android 11 and later belongs to the shell and Kino cannot enter. `download`: Download/kino-dev, which Kino reads only where Android lets it (All files access on Android 11 and later).
 */
export function remotePath(pkg, id, dest = "app") {
  if (!PLUGIN_ID.test(id)) throw new Error(`"${id}" is not a plugin id Kino accepts (a-z, 0-9 and "-", 2 to 40 characters)`);
  const dir = dest === "download" ? "/sdcard/Download/kino-dev" : `/sdcard/Android/data/${pkg}/files`;
  return { dir, file: `${dir}/${id}.kinoplugin` };
}

/** The adb argument lists of one push ([serial] null: adb's only device). */
export function adbCommands({ serial = null, pkg = COMMUNITY_PACKAGE, local, remote, token, sha256, dest = "app" }) {
  const s = serial ? ["-s", serial] : [];
  const dir = remote.slice(0, remote.lastIndexOf("/"));
  return {
    // Prints "ready" when the folder is there. Kino's own is never made from here (pushOnce asks Kino); one an earlier kit made, the
    // shell's (-O) and empty, goes, so Kino can make its own.
    folder: [...s, "shell", dest === "download" ? `mkdir -p ${dir} && echo ready; true` : `[ -O ${dir} ] && rmdir ${dir}/kino-dev ${dir} 2>/dev/null; [ -d ${dir} ] && echo ready; true`],
    push: [...s, "push", local, remote],
    // -f 32: FLAG_INCLUDE_STOPPED_PACKAGES, so a Kino that was force-stopped still gets it.
    broadcast: [...s, "shell", "am", "broadcast", "-a", ACTION, "-n", `${pkg}/${RECEIVER}`, "-f", "32", "--es", "file", remote, "--es", "sha256", sha256, "--es", "token", token],
    logcat: [...s, "logcat", "-v", "raw", "-s", `${LOG_TAG}:I`, "-T", "1"],
    // The pushed copy Kino won't read (devmode off) or refused: it would stay in the folder otherwise.
    remove: [...s, "shell", "rm", "-f", remote],
  };
}

/** Whether a push answered [kind] leaves its file on the device for the kit to delete: Kino read nothing, or refused it. */
export const removesRemote = (kind) => kind === "off" || kind === "refused";

/** Which of Kino's result lines [line] is: installed, consent, refused or off; null for anything else. */
export function resultKind(line) {
  const text = line.replace(/^\[[A-Za-z0-9]+\]\s*/, "");
  if (text.startsWith("installed:")) return "installed";
  if (text.startsWith("needs consent on the device:")) return "consent";
  if (text.startsWith("refused:")) return "refused";
  if (text.startsWith("devmode off")) return "off";
  return null;
}

/**
 * [fn] called once [ms] after the last of a burst of calls; a call while [fn] still runs (a promise) runs it once more after.
 * [timers] is injectable for tests.
 */
export function debounce(fn, ms = DEBOUNCE_MS, timers = { setTimeout, clearTimeout }) {
  let timer = null, running = false, again = false;
  const run = async () => {
    timer = null;
    if (running) { again = true; return; }
    running = true;
    try { await fn(); } finally {
      running = false;
      if (again) { again = false; trigger(); }
    }
  };
  const trigger = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = timers.setTimeout(run, ms);
  };
  return trigger;
}

/** Refreshes a game's file list (screen.web) the way `npm run build` does; the manifest is rewritten only when it changed. */
async function refreshGameFiles(dir) {
  const manifestFile = join(dir, "kino-plugin.json");
  const text = readFileSync(manifestFile, "utf8");
  const m = JSON.parse(text);
  const web = m.screen?.web;
  if (!web) return;
  const { writeFilesList } = await import("./game/build-files.mjs");
  writeFilesList(dir, web, { inline: !web.index && Array.isArray(web.files) });
  const next = JSON.stringify(m, null, 2) + "\n";
  if (next !== text) writeFileSync(manifestFile, next);
}

/**
 * The plugin's files as Kino's export holds them (`PluginFileExporter`): the manifest, its entry, its icon, the panel and screen
 * icons and, for a game, its files index and page files. Never packs, never anything else in the folder.
 */
export function pluginFiles(dir) {
  const root = resolve(dir);
  const manifestBytes = readFileSync(join(root, "kino-plugin.json"));
  const m = JSON.parse(manifestBytes.toString("utf8"));
  const names = [m.entry, m.icon, m.panel?.iconFile, m.screen?.iconFile].filter((n) => typeof n === "string");
  const web = m.screen?.web;
  if (web) {
    const list = web.index ? JSON.parse(readFileSync(join(root, web.index.path ?? INDEX_FILE), "utf8")).files : web.files;
    if (web.index) names.push(web.index.path ?? INDEX_FILE);
    for (const f of list ?? []) names.push(f.path);
  }
  const files = [["kino-plugin.json", manifestBytes]];
  // apiVersion 44 screen.fonts, as the app reads the manifest (version gate and enhancements): it refuses a file holding a font
  // it does not declare. A missing or oversize one is left out, as Kino's install leaves it out.
  const F = contract.manifest.screen.fonts;
  for (const f of validateManifest(manifestBytes.toString("utf8")).manifest?.screen?.fonts ?? []) {
    const at = join(root, f.path);
    if (existsSync(at) && statSync(at).size <= F.maxBytes) names.push(f.path);
  }
  for (const n of names) if (!files.some(([have]) => have === n)) files.push([n, readFileSync(join(root, n))]);
  return { manifest: m, files };
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

/** A ZIP of [entries] (`[name, Buffer]`), deflated unless that would pass Kino's 200:1 ratio cap, UTF-8 names, no data descriptors. */
export function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const deflated = deflateRawSync(data, { level: 9 });
    const stored = deflated.length * 200 + 1024 < data.length || deflated.length >= data.length;
    const body = stored ? data : deflated;
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(stored ? 0 : 8, 8);
    head.writeUInt16LE(0, 10); head.writeUInt16LE(0x21, 12); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(body.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(nameBytes.length, 26); head.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(stored ? 0 : 8, 10);
    cen.writeUInt16LE(0, 12); cen.writeUInt16LE(0x21, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBytes.length, 28); cen.writeUInt32LE(offset, 42);
    locals.push(head, nameBytes, body);
    centrals.push(cen, nameBytes);
    offset += head.length + nameBytes.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** The `.kinoplugin` of [dir]: its files and a `kino-export.json` naming each with its sha256 (no original address: unsigned). */
export function buildPluginFile(dir, now = new Date()) {
  const { manifest: m, files } = pluginFiles(dir);
  if (typeof m.id !== "string" || !PLUGIN_ID.test(m.id)) throw new Error(`kino-plugin.json: "${m.id}" is not a plugin id Kino accepts (a-z, 0-9 and "-", 2 to 40 characters)`);
  const info = {
    format: 1, exportedAt: now.toISOString(), pluginId: m.id, name: (typeof m.name === "string" ? m.name : m.id).slice(0, 200),
    version: m.version, originalAddress: null, kinoVersion: "kit-dev",
    files: Object.fromEntries(files.map(([n, d]) => [n, createHash("sha256").update(d).digest("hex")]).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  // Not indented: Kino up to 1.1.1 refuses more than 16 KB of it, which a game of some 170 files is past.
  return { id: m.id, version: m.version, bytes: zip([...files, ["kino-export.json", Buffer.from(JSON.stringify(info))]]) };
}

/**
 * The content hash of every file Kino could be pushed from (no node_modules, .git or packs): what --watch compares. A file or
 * folder that vanishes while it is read (an editor's temporary file) is skipped. [fs] is injectable for tests.
 */
export function snapshot(dir, fs = { readdirSync, statSync, readFileSync }) {
  const out = new Map();
  const gone = (e) => e?.code === "ENOENT" || e?.code === "ENOTDIR";
  const walk = (rel) => {
    let names;
    try { names = fs.readdirSync(join(dir, rel)); } catch (e) { if (gone(e)) return; throw e; }
    for (const name of names) {
      if (!rel && (name === "node_modules" || name === ".git" || name === "packs")) continue;
      const path = rel ? `${rel}/${name}` : name;
      try {
        if (fs.statSync(join(dir, path)).isDirectory()) walk(path);
        else out.set(path, createHash("sha256").update(fs.readFileSync(join(dir, path))).digest("hex"));
      } catch (e) {
        if (!gone(e)) throw e;
      }
    }
  };
  walk("");
  return out;
}

const sameSnapshot = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** Kino's result line for [token], read from logcat; null after [ms]. */
function awaitResult(adb, args, token, ms = RESULT_TIMEOUT_MS) {
  return new Promise((done) => {
    const p = spawn(adb, args, { stdio: ["ignore", "pipe", "ignore"] });
    let buf = "";
    const finish = (line) => { clearTimeout(timer); p.kill(); done(line); };
    const timer = setTimeout(() => finish(null), ms);
    p.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      const hit = lines.find((l) => l.includes(`[${token}]`));
      if (hit) finish(hit.trim());
    });
    p.on("error", () => finish(null));
  });
}

/** What a push writes in the folder itself first: the --build command's output and a game's file list. */
async function prepare(o) {
  const dir = resolve(o.dir);
  if (o.build) execFileSync(o.build, { cwd: dir, stdio: "inherit", shell: true });
  await refreshGameFiles(dir);
}

/** One push: build, pack, adb push, broadcast, Kino's answer. Returns its result kind (or "error"). [exec] and [awaitLine]: for tests. */
export async function pushOnce(o, log = console.log, { prepared = false, exec = execFileSync, awaitLine = awaitResult } = {}) {
  const dir = resolve(o.dir);
  if (!prepared) await prepare(o);
  const { id, version, bytes } = buildPluginFile(dir);
  const tmp = mkdtempSync(join(tmpdir(), "kino-dev-"));
  try {
    const local = join(tmp, `${id}.kinoplugin`);
    writeFileSync(local, bytes);
    const remote = remotePath(o.pkg, id, o.dest);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const commands = (token) => adbCommands({ serial: o.device, pkg: o.pkg, local, remote: remote.file, token, sha256, dest: o.dest });
    const cmd = commands("");
    const folder = () => String(exec(o.adb, cmd.folder, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).includes("ready");
    const ask = () => {
      const token = randomBytes(6).toString("hex");
      const answer = awaitLine(o.adb, commands(token).logcat, token);
      exec(o.adb, commands(token).broadcast, { stdio: "ignore" });
      return answer;
    };
    let line = null, there = folder();
    // A Kino that never used its folder makes it as it looks for the file, which is not there yet: that first answer is a refusal.
    if (!there) { line = await ask(); there = folder(); }
    if (there) {
      exec(o.adb, cmd.push, { stdio: "ignore" });
      line = await ask();
    }
    if (!line) {
      log(`${id} ${version}: no answer from Kino in ${RESULT_TIMEOUT_MS / 1000} s (is ${o.pkg} installed and up to date?)`);
      return "error";
    }
    log(line.replace(/^\[[A-Za-z0-9]+\]\s*/, ""));
    const kind = resultKind(line) ?? "error";
    if (removesRemote(kind)) { try { exec(o.adb, cmd.remove, { stdio: "ignore" }); } catch {} }
    return kind;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  const dir = resolve(o.dir);
  if (!existsSync(join(dir, "kino-plugin.json"))) { console.error(`no kino-plugin.json in ${dir}`); return 2; }
  let last = null;
  // The folder is read right after the push's own writes (a --build output, a game's list) and BEFORE the upload: what the
  // push wrote never triggers another one, and a save made while it uploads does.
  const once = async () => {
    try {
      await prepare(o);
      last = snapshot(dir);
      return await pushOnce(o, console.log, { prepared: true });
    } catch (e) { console.error(e.message); return "error"; }
  };
  const first = await once();
  if (!o.watch) return first === "installed" ? 0 : 1;
  const trigger = debounce(async () => {
    // Nothing a save does may stop --watch: an error is said and the next save tries again.
    try {
      if (last && sameSnapshot(snapshot(dir), last)) return;
      await once();
    } catch (e) {
      console.error(e.message);
    }
  });
  watch(dir, { recursive: true }, (_, name) => {
    if (name && /^(node_modules|\.git|packs)([\\/]|$)/.test(name)) return;
    trigger();
  });
  console.error(`watching ${dir} (Ctrl+C to stop)`);
  return new Promise(() => {});
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { if (typeof code === "number") process.exitCode = code; });
}
