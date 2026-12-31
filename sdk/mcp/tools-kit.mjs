// Kit tools: create, validate and run a plugin through the kit's own scripts.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { SERVER_SDK, findKit, kitResult, runKit } from "./kit.mjs";
import { normalizeBinding } from "../seal.mjs";

const timeoutMs = { type: "number", description: "Kill the kit script after this many ms (default 120000, max 600000)." };
const folderProp = { type: "string", description: "Plugin folder (absolute, or relative to the server's cwd; spaces are fine)." };
const str = { type: "string" };
const strList = { type: "array", items: str };

const INIT_FLAGS = ["id", "name", "host", "store", "kind", "repo", "door", "call", "stream"];

// Flags of init.mjs, only the ones given.
export function initFlags(a) {
  const flags = [];
  for (const k of INIT_FLAGS) if (a[k]) flags.push(`--${k}`, String(a[k]));
  if (a.with?.length) flags.push("--with", a.with.join(","));
  if (a.bundle) flags.push("--bundle");
  return flags;
}

// Copies sdk/ (without sdk/test/), contract.json and kino.d.ts into the folder; never overwrites.
function copyKit(folder) {
  const kit = findKit();
  const skipTest = join(SERVER_SDK, "test");
  cpSync(SERVER_SDK, join(folder, "sdk"), { recursive: true, force: false, errorOnExist: false, filter: (src) => src !== skipTest });
  if (kit.contractPath) {
    const cp = (src, name) => { const dst = join(folder, name); if (existsSync(src) && !existsSync(dst)) cpSync(src, dst); };
    cp(kit.contractPath, "contract.json");
    cp(join(dirname(kit.contractPath), "kino.d.ts"), "kino.d.ts");
  }
}

async function createPlugin(a) {
  const folder = resolve(a.folder);
  const server = findKit();
  mkdirSync(dirname(folder), { recursive: true });
  const init = await runKit(server, "init", [folder, ...initFlags(a)], { cwd: dirname(folder), timeoutMs: a.timeoutMs });
  const res = kitResult(server, init);
  if (res.isError) return res;
  let text = res.text, isError = false;
  try { copyKit(folder); text += "\ncopied sdk/ (without sdk/test/), contract.json and kino.d.ts into the folder"; }
  catch (e) { return { text: `${text}\ncopy of the kit failed: ${e.message}`, isError: true }; }
  if (a.bundle) return { text: `${text}\nnext: npm install && npm run build, then kino_validate (plugin.js is written by the build)`, isError };
  const v = kitResult(findKit(folder), await runKit(findKit(folder), "validate", ["."], { cwd: folder, timeoutMs: a.timeoutMs }));
  return { text: `${text}\n\n${v.text}`, isError: v.isError };
}

async function validate(a) {
  const folder = resolve(a.folder);
  const kit = findKit(folder);
  const args = [".", ...(a.repo ? ["--repo", a.repo] : []), ...(a.run ? ["--run", a.run, ...(a.args ?? [])] : [])];
  for (const [k, v] of Object.entries(a.config ?? {})) args.push("--config", `${k}=${v}`);
  if (a.replay) args.push("--replay", resolve(folder, a.replay));
  return kitResult(kit, await runKit(kit, "validate", args, { cwd: folder, timeoutMs: a.timeoutMs }));
}

async function run(a) {
  const folder = resolve(a.folder);
  const kit = findKit(folder);
  const args = [...(a.within ? ["--within", a.within] : []), ".", a.fn, ...(a.args ?? [])];
  return kitResult(kit, await runKit(kit, "run", args, { cwd: folder, env: a.env, timeoutMs: a.timeoutMs }));
}

const RUN_DESC = "Runs one function of a plugin under Node with the same `kino` API the app provides, and prints what the app would keep. " +
  "fn: search, home, browse <ref> [cursor], episodes <ref>, resolve <ref>, sign <json>, migrate <json>, settingsStatus, action <key>, validateSettings <json>, " +
  "live (categories|channels|guide|search|playlist), storeSync, storeList, storeSearch, section [tab], categories, theme, subtitles, track, segments, upNext, lyrics, " +
  "panel, panelAction, playerEvent, screen, screenEvent <name>, homeSection <id> [--tab <tab>] [--light], playerSlot, playerSlotAction, meta, job, notifications, proto <door>.<call>, ... (see run.mjs header). " +
  "Put the function's own arguments in `args`. `env` takes KINO_* names the kit reads: KINO_TYPE, KINO_LANG, KINO_LANGS, KINO_NUVIO_FIXTURE, KINO_TMDB_FIXTURE, KINO_META_FIXTURE, " +
  "KINO_LIBRARY_FIXTURE, KINO_THUMBNAIL_FIXTURE, KINO_COINS_BALANCE, KINO_AI_REPLY, KINO_AI_ERROR, KINO_IDENTITY_TG, KINO_*_REVOKED, ... " +
  "KINO_TMDB_KEY and KINO_VAULT_SECRET must be set in the MCP config's env, not passed here.";

// The author key: `key` (with ~ expanded) or ~/.config/kino/kino-author-key.pem, resolved at call time.
function keyPathOf(key) {
  const home = homedir();
  if (!key) return join(home, ".config", "kino", "kino-author-key.pem");
  return resolve(key === "~" ? home : key.startsWith("~/") || key.startsWith(`~${sep}`) ? join(home, key.slice(2)) : key);
}

// The git working-tree root holding the path (a `.git` entry in a parent folder), or null.
export function insideGitTree(path) {
  // Follow symlinks/junctions: start from the real location of the deepest existing ancestor.
  let d = dirname(resolve(path));
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  try { d = realpathSync(d); } catch { /* keep d */ }
  for (; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
  }
}

const fail = (text) => ({ text, isError: true });

async function sign(a) {
  if (!["keygen", "sign", "seal"].includes(a.action)) return fail('action must be "keygen", "sign" or "seal"');
  const keyPath = keyPathOf(a.key);
  // A value starting with "-" would be read by seal.mjs as one of its own flags (e.g. --keygen).
  for (const k of ["repo", "name", "manifest", "key", "use", "encoding"]) {
    if (a[k] !== undefined && (typeof a[k] !== "string" || a[k].startsWith("-"))) return fail(`${k} must be a string that does not start with "-"`);
  }
  if (a.use !== undefined && a.use !== "cipher-key") return fail('use must be "cipher-key"');
  if (a.encoding !== undefined && !["hex", "base64"].includes(a.encoding)) return fail('encoding must be "hex" or "base64"');
  if (a.use !== undefined && a.encoding === undefined) return fail("use needs encoding");
  if (a.use === undefined && a.encoding !== undefined) return fail("encoding needs use");
  if (a.repo !== undefined) { try { normalizeBinding(a.repo); } catch (e) { return fail(e.message); } }
  if (a.action === "keygen" || a.action === "sign") {
    const root = insideGitTree(keyPath);
    if (root) return fail(`refusing a key inside a git working tree (${root}): keep it outside any repository, e.g. ~/.config/kino/`);
  }
  if (a.action === "keygen") {
    mkdirSync(dirname(keyPath), { recursive: true });
    const server = findKit();
    const res = kitResult(server, await runKit(server, "seal", ["--keygen", "--key", keyPath], { timeoutMs: a.timeoutMs }));
    return res.text.includes("PRIVATE KEY") ? { text: "key written; output withheld", isError: res.isError } : res;
  }
  if (!a.folder || !a.repo) return fail(`${a.action} needs folder and repo`);
  const folder = resolve(a.folder);
  // The server's own kit, never the plugin's sdk/ copy: a cloned plugin could tamper with it and read the key or the secret.
  const kit = findKit();
  if (a.action === "sign") {
    const args = ["--sign", "--repo", a.repo, "--key", keyPath, ...(a.manifest ? ["--manifest", a.manifest] : [])];
    return kitResult(kit, await runKit(kit, "seal", args, { cwd: folder, timeoutMs: a.timeoutMs }));
  }
  if (!a.name) return fail("seal needs name");
  const file = join(folder, ".kino-secrets.json");
  let value;
  try { value = JSON.parse(readFileSync(file, "utf8"))?.[a.name]; } catch { /* reported below */ }
  if (typeof value !== "string") {
    return fail(`put the value by hand in ${file} as { "${a.name}": "…" } (the kit's test-secrets file, already git-ignored by init); this tool never takes the value itself`);
  }
  const use = a.use ? ["--use", a.use, "--encoding", a.encoding] : [];
  const out = await runKit(kit, "seal", ["--repo", a.repo, "--name", a.name, ...use], { cwd: folder, input: value, timeoutMs: a.timeoutMs });
  const output = out.output, res = kitResult(kit, out);
  return value.length >= 8 && output.includes(value) ? { text: "sealing finished; output withheld because it echoed the value", isError: true } : res;
}

// Never the app's --watch (never ends), --build (arbitrary shell command) or --adb (arbitrary executable): see PUSH_DESC.
const PUSH_TIMEOUT_MS = 150000; // dev.mjs waits 60 s for Kino's answer, plus packing and adb push, plus margin
async function push(a) {
  for (const k of ["folder", "device", "package", "dest"]) {
    // A leading "-" would be read by dev.mjs as one of its own flags.
    if (a[k] !== undefined && (typeof a[k] !== "string" || a[k].startsWith("-") || /[\x00-\x1f\x7f]/.test(a[k]))) return fail(`${k} must be a string that does not start with "-" and has no control characters`);
  }
  if (!a.folder) return fail("push needs folder");
  if (a.play !== undefined && typeof a.play !== "boolean") return fail("play must be a boolean");
  if (a.package !== undefined && a.play) return fail("package and play are mutually exclusive");
  if (a.package !== undefined && !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(a.package)) return fail(`${a.package} is not an Android package name`);
  if (a.dest !== undefined && !["app", "download"].includes(a.dest)) return fail('dest must be "app" or "download"');
  const folder = resolve(a.folder);
  const kit = findKit(folder);
  if (!existsSync(join(kit.sdkDir, "dev.mjs"))) return fail(`${kit.sdkDir} has no dev.mjs: this kit is too old for kino_push. Update sdk/ from kinotvapp/kino-plugin-sdk.`);
  const args = ["push", ".", ...(a.device ? ["--device", a.device] : []), ...(a.package ? ["--package", a.package] : a.play ? ["--play"] : []), ...(a.dest ? ["--dest", a.dest] : [])];
  return kitResult(kit, await runKit(kit, "dev", args, { cwd: folder, timeoutMs: PUSH_TIMEOUT_MS }));
}

export const PUSH_DESC = "Installs the plugin in `folder` on a phone or TV running Kino, through the kit's developer mode (sdk/dev.mjs push): packs it, sends it with adb and returns the script's output, ending with Kino's one result line " +
  "(installed / needs consent on the device / refused: <why> / developer mode off); isError when it did not install. " +
  "Device prerequisites: Kino 1.1.0 or later; Ajustes > Ajustes de todos los perfiles > Plugins > 'Modo desarrollador de plugins' on; adb debugging on; adb in PATH, or its path in the ADB environment variable. " +
  "The first push of a plugin asks the person for consent on the device: tell them to accept it there, then push again. " +
  "`device` is the adb serial when several are connected; `package` the applicationId of a non-default Kino build (default com.arkiv.player.light) or `play: true` for the Play build (app.kinoverse), never both; `dest` is app (default) or download. " +
  "This tool does not offer --watch (a process that never ends does not fit a tool call), --build or --adb: to re-push on every save, tell the person to run `node sdk/dev.mjs push --watch` in a terminal in the plugin folder.";

export const kitTools = [
  {
    name: "kino_create_plugin",
    description: "Scaffolds a new Kino plugin folder (init.mjs), copies the kit (sdk/, contract.json, kino.d.ts) into it without overwriting anything, and validates it unless bundle is set. " +
      "It can also scaffold a Kino Games (Kino Juegos) game: kind \"game\" (apiVersion 41, Kino 1.1.0+), a local HTML/canvas page run full screen offline, with the game kit copied to game/kit/; `with` then takes only rigid (planck.js rigid bodies) and raycast (first-person); for a normal plugin `with` takes the capabilities byteSource, images, catalog, socket. " +
      "After changing files under game/ run `npm run build` (or `node sdk/game/build-files.mjs .`) in the folder to refresh screen.web.files (sizes and sha256) before kino_validate or kino_push.",
    inputSchema: {
      type: "object", required: ["folder"],
      properties: {
        folder: folderProp, id: str, name: str, host: str, with: { ...strList, description: "Normal plugin: byteSource, images, catalog, socket. kind game: rigid, raycast." },
        store: { type: "string", enum: ["local", "live"] }, bundle: { type: "boolean" },
        kind: { type: "string", enum: ["provider", "consumer", "game"], description: "provider/consumer: plugin protocol scaffolds; game: a Kino Games game (apiVersion 41)." }, repo: str, door: str, call: str, stream: str, timeoutMs,
      },
    },
    handler: createPlugin,
  },
  {
    name: "kino_validate",
    description: "Checks a plugin the way Kino does (manifest, entry, exports), optionally running one function (`run`) with fixtures (`replay`) and settings (`config`). Uses the plugin's own sdk/ when it has one.",
    inputSchema: {
      type: "object", required: ["folder"],
      properties: { folder: folderProp, repo: str, run: str, args: strList, config: { type: "object", additionalProperties: true }, replay: { type: "string", description: "Fixtures file, relative to the folder." }, timeoutMs },
    },
    handler: validate,
  },
  {
    name: "kino_run",
    description: RUN_DESC,
    inputSchema: {
      type: "object", required: ["folder", "fn"],
      properties: { folder: folderProp, fn: str, args: strList, within: str, env: { type: "object", additionalProperties: { type: "string" } }, timeoutMs },
    },
    handler: run,
  },
  {
    name: "kino_sign",
    description: "Author key, signature and sealed secrets. keygen: creates the author key (default ~/.config/kino/kino-author-key.pem; refused inside a git working tree; never overwrites; only the path and fingerprint are returned). " +
      "sign: signs the plugin's entry into its manifest for repo owner/repo. seal: seals the secret `name` for repo owner/repo (optional use=cipher-key with encoding hex|base64); the value is read from the plugin's `.kino-secrets.json`. " +
      "NEVER ask the person for a secret's value and never put one in a tool call: tell them to write it themselves in `.kino-secrets.json` as { \"<name>\": \"…\" }.",
    inputSchema: {
      type: "object", required: ["action"],
      properties: {
        action: { type: "string", enum: ["keygen", "sign", "seal"] }, folder: folderProp, key: { type: "string", description: "Author key path (~ allowed)." },
        repo: { type: "string", description: "GitHub owner/repo[/path] the signature or seal is bound to." }, manifest: str, name: { type: "string", description: "Secret name (the key in .kino-secrets.json)." },
        use: { type: "string", enum: ["cipher-key"] }, encoding: { type: "string", enum: ["hex", "base64"] }, timeoutMs,
      },
    },
    handler: sign,
  },
  {
    name: "kino_push",
    description: PUSH_DESC,
    inputSchema: {
      type: "object", required: ["folder"],
      properties: { folder: folderProp, device: { type: "string", description: "adb serial (adb devices)." }, package: { type: "string", description: "Kino's applicationId, default com.arkiv.player.light." }, play: { type: "boolean", description: "Target the Play build (app.kinoverse)." }, dest: { type: "string", enum: ["app", "download"] } },
    },
    handler: push,
  },
];
