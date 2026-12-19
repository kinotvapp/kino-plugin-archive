// Limits of screen.web.packs (downloadable content packs) and of the files index, read from contract.json
// (manifest.screen.web.packs and .index); the fallbacks are the same values, for a contract.json copied from an older kit.
import { contract } from "./contract.mjs";

const c = contract.manifest?.screen?.web?.packs ?? {};
export const PACK_LIMITS = {
  maxPacks: c.maxPacks ?? 32,
  maxPackBytes: c.maxPackBytes ?? 64_000_000,
  maxTotalBytes: c.maxTotalBytes ?? 512_000_000,
  idPattern: new RegExp(c.idPattern ?? "^[a-z0-9-]{1,40}$"),
  idText: c.idPattern ? `matching ${c.idPattern}` : "a-z0-9-, 1 to 40 characters",
  prefetch: c.prefetch ?? ["none", "wifi", "always"],
};

/** The files index: its file name's home (next to kino-plugin.json) and size cap, shared by build-files and validate. */
export const INDEX_FILE = contract.manifest?.screen?.web?.index?.file ?? "kino-files.json";
export const INDEX_MAX_BYTES = contract.manifest?.screen?.web?.index?.maxBytes ?? 2_000_000;

const MAX_PATH_CHARS = contract.manifest?.maxPathChars ?? 200;

/** A manifest/index file path: relative, at most MAX_PATH_CHARS, segments of letters, digits, "." "_" and "-", never "." or "..". */
export const relPathOk = (p) => typeof p === "string" && p.length <= MAX_PATH_CHARS && !p.startsWith("/") && !p.includes("\\") && p.split("/").every((s) => /^[A-Za-z0-9._-]+$/.test(s) && s !== "." && s !== "..");

/** Kino's own addresses on the page's origin (`/_kino/img/<id>`): no game path may start with it, in any case. */
const RESERVED_PREFIX = contract.manifest?.screen?.web?.reservedPrefix ?? "_kino/";

/**
 * Rules over the whole resolved list (the app mirrors them): no game path may start with a `packs` segment or with `_kino/`
 * (any case), and no two entries of game files + `packs/<id>/<path>` may differ only in case. [packs] is `[{ id, files }]`.
 * Returns messages.
 */
export function resolvedListProblems(files, packs = []) {
  const out = [], seen = new Set();
  const add = (p) => { const k = p.toLowerCase(); if (seen.has(k)) out.push(`${p}: another file differs only in upper/lower case`); seen.add(k); };
  for (const f of files) {
    const p = String(f?.path ?? "").replace(/^\.\//, "");
    if (p.split("/")[0].toLowerCase() === "packs") out.push(`${p}: a game file cannot live under packs/ (that folder is for downloadable packs)`);
    if (p.toLowerCase().startsWith(RESERVED_PREFIX)) out.push(`${p}: a game file cannot start with ${RESERVED_PREFIX} (Kino keeps it for its own addresses)`);
    add(p);
  }
  for (const pk of packs) for (const f of pk.files ?? []) add(`packs/${pk.id}/${String(f?.path ?? "").replace(/^\.\//, "")}`);
  return out;
}
