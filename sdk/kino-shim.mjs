// Node stand-in for the `kino` global Kino gives plugins (see GUIDE.md). Same shapes, same host
// check, same caps and error codes as the app, read from contract.json. Node 18+ (global fetch).
//
// Kino's own app code is authoritative: its own network and host-gate logic decide what a plugin
// may really do. This file only APPROXIMATES their host, redirect and request-cap rules so you can
// develop locally; if the two ever disagree, the app is right. Known differences:
// kino.html.select exists only in the app (it uses Jsoup); a host that resolves to a private
// address is not refused; the cookie jar keeps name/value/domain/path/expiry/secure but not every
// RFC 6265 corner; nothing enforces the per-call time or memory limits.
//
// Sealed secrets (spec 2026-09-29-plugin-sealed-secrets-design.md §5, §6): this kit can never open
// a seal -- only the app, with the native private key, can -- so it reads the PLAIN values straight
// from `.kino-secrets.json` next to the manifest (`{ "<name>": "<value>" }`, written by hand during
// development; `seal.mjs` only ever produces the sealed string that goes in the manifest) and
// simulates the app's marker, substitution, declared-host-and-https and redaction rules on top of that.
import { aiOriginAllowed, currentQrOrigin, currentQueueOrigin, kitCall, kitJobRequest, kitPanelPress, kitScreenCall, qrScanOriginAllowed, queueWriteAllowed } from "./kit-call.mjs";
import { entryJson as queueEntryJson, MusicQueueState, QueueRefused } from "./queue.mjs";
import { answerFor as visualBrowserAnswer, parseOptions as visualBrowserOptions, VISUAL_BROWSER_ONLY_FROM } from "./visual-browser.mjs";
import { gunzipSync } from "node:zlib";
import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, pbkdf2Sync, randomBytes, randomUUID, timingSafeEqual, sign as nodeSign, verify as nodeVerify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyImageThemeGoOf, allowsByteSource, allowsImageRefs, queueTracksOf, anyFetchRefusal, BYTE_STREAM_INVALID, byteSourceOf, readAnswer, readRangeProblem, anyHostBudget, contract, featureApiVersion, fetchAnyHost, hostMatches, imageAnswer, isPublicIpv4Literal, imageRefOf, isUserServer, kb, schemeAllowed, syncCallCap } from "./contract.mjs";
import { decodeCipherKey } from "./seal.mjs";
import { keepsAddresses } from "./screen.mjs";
import { filterRelevant, shortQuery, sortBySimilarity } from "./kino-rank.mjs";
import { createSharedStore, kitSharedApi } from "./shared.mjs";
import { kitNotificationsApi } from "./notices.mjs";
import { kitCoinsApi } from "./coins.mjs";
import { protocolError } from "./protocol.mjs";

// Captured at load: the runner later replaces console.error to keep stdout clean, and kino.log
// must not be routed through that replacement (it would print two prefixes).
const writeErr = console.error.bind(console);

const SDK_DIR = dirname(fileURLToPath(import.meta.url));

export function kinoError(code, message, options) {
  const c = typeof code === "string" && /^[a-z_]{1,32}$/.test(code) ? code : "unknown";
  const e = new Error(String(message ?? "").slice(0, contract.errors.maxMessageChars));
  Object.defineProperty(e, "name", { value: `KinoError_${c}` });
  Object.defineProperty(e, "code", { value: c, enumerable: true });
  // `{ userMessage }`: the plugin's own sentence for the person. Like the app: an own data property
  // (a getter never runs), a string only, cut one character over the limit (then it is not shown).
  let s = null;
  try {
    const d = options !== null && typeof options === "object" ? Object.getOwnPropertyDescriptor(options, "userMessage") : undefined;
    if (d && typeof d.value === "string") s = d.value.slice(0, contract.errors.maxUserMessageChars + 1);
  } catch { s = null; }
  if (s !== null) Object.defineProperty(e, "userMessage", { value: s, enumerable: true });
  return e;
}

// A kino.fetch `host_not_allowed` naming the refused host in `e.host`, like the app (Kino 0.9.55, contract.json
// fetch.errorHostField).
function hostRefused(message, hostname) {
  const e = kinoError("host_not_allowed", message);
  Object.defineProperty(e, contract.fetch.errorHostField, { value: String(hostname).slice(0, contract.fetch.maxErrorHostChars), enumerable: true });
  return e;
}

// The app's PluginErrors.shownSentence / PluginErrorText.reason rule, approximated (the app is
// authoritative; it also hides a sentence that holds one of the person's passwords).
const URL_RE = /\b(?:https?|wss?|ftp):\/\/\S+/i;
const PREFIX_RE = /^(?:Uncaught\b\s*|(?:[A-Za-z_$][\w$.]*)?(?:Error|Exception)\s*:\s*|\[[^\]\n]{0,40}\]\s*)/;
const CODE_CHARS_RE = /[{}()[\]<>=;$_`"|\\/]/;
const CODE_WORDS_RE = /\b(?:undefined|null|NaN|function|prototype|is not defined|unexpected token)\b/;
const PROSE_ASIDE_RE = /(?<=\s)\((?=[^)]*\p{L}{2,})[\p{L}\p{N} ,.¿?¡!'%-]{1,60}\)(?=[\s.,:!?]|$)/gu;

const PUNCTUATION = " .,:;¿?¡!'’‘“”«»()%-–—▸";
const MAX_DIGITS = 6;
// Basic Latin and Latin-1 letters (what Spanish, Portuguese and English write), 0-9, the plain space and PUNCTUATION.
// Latin-1's × ÷ and the letters NFD keeps whole (ø æ ð þ ß) are refused: no Spanish word needs them.
const NOT_LETTERS_HERE = "×÷ØøÆæÐðÞþß";
const allowedChar = (ch) => /[a-zA-Z0-9]/.test(ch) || PUNCTUATION.includes(ch) || (ch >= "À" && ch <= "ÿ" && !NOT_LETTERS_HERE.includes(ch));
const GLUED_DIGIT_RE = /\p{L}[0-9]|[0-9]\p{L}/u;
// What a text spells: lowercase, no accents, a-z only; `one` is what a 1 reads as, 0 reads as o.
const letters = (text, one) => [...text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase()]
  .map((c) => (c === "1" ? one : c === "0" ? "o" : c)).filter((c) => c >= "a" && c <= "z").join("");
const kinoSkeleton = (text) => letters([...text].map((c) => ("lL!¡|".includes(c) ? "i" : c)).join(""), "i");
const DOMAIN_RES = [/[\p{L}\p{N}][.]\p{L}/u, /\s[.]/u, /[.]\s+[a-z]{2,6}(?!\p{L})/u];
const LONG_STEMS = ["contrasen", "passw", "passc", "credencial", "daviplata", "whatsapp", "telegram", "transfer", "consign", "tarjeta", "deposit", "verificati"];
const WORD_STEMS = ["abon", "recarg", "clave", "token", "cedula"];
const WORDS = new Set(["pin", "pins", "cvv", "cvc", "otp", "www", "dot", "arroba"]);
const TLDS = "com|net|org|co|app|dev|io|tv|xyz|info|site|online|click|link|lat|mx|ar|cl|pe|us|biz|club|live|shop|store|top|vip|cc|gg|ws|ly";
const SPELLED_DOMAIN_RE = new RegExp(`(?:punto|dot)(?:${TLDS})$`);
// Runs of 3+ one-letter words read as one word ("N e q u i").
const collapseSpelled = (words) => {
  const out = [];
  for (let i = 0; i < words.length;) {
    let j = i;
    while (j < words.length && words[j].length === 1) j++;
    if (j - i >= 3) { out.push(words.slice(i, j).join("")); i = j; } else { out.push(words[i]); i++; }
  }
  return out;
};
// Runs of 2+ neighbouring words of up to 3 letters, joined from each of their words on ("Ne qui", "pa go").
const shortRuns = (words) => {
  const out = [];
  for (let i = 0; i < words.length;) {
    let j = i;
    while (j < words.length && words[j].length <= 3) j++;
    for (let k = i; k < j - 1; k++) out.push(words.slice(k, j).join(""));
    i = Math.max(j, i + 1);
  }
  return out;
};
// Spaces kept between ordinary words, a split word read whole; 1 read as i and as l, 0 as o (the app's PluginErrors.asks).
const asks = (s) => ["i", "l"].some((one) => {
  const words = collapseSpelled(s.split(/\s+/).map((w) => letters(w, one)).filter((w) => w));
  const windows = [];
  for (let n = 1; n <= 4; n++) for (let i = 0; i + n <= words.length; i++) windows.push(words.slice(i, i + n).join(""));
  const shorts = [...words, ...shortRuns(words)];
  return LONG_STEMS.some((st) => windows.some((w) => w.includes(st))) || windows.some((w) => SPELLED_DOMAIN_RE.test(w)) ||
    /codigo.*(?:sms|verific|llego)/.test(words.join(" ")) ||
    shorts.some((w) => w.includes("nequi") || WORDS.has(w) || WORD_STEMS.some((st) => w.startsWith(st)) || (w.startsWith("pag") && !w.startsWith("pagin")));
});

/** Whether the app lets [name] introduce a plugin's sentence ("Mensaje de <name>: …"). */
export function safeName(name) {
  return typeof name === "string" && name.length > 0 && name.trim() === name && [...name].every(allowedChar) && !name.includes(":") && !GLUED_DIGIT_RE.test(name) && !kinoSkeleton(name).includes("kino");
}

/** Why the app would NOT show [err]'s userMessage, or null when it would (the app also checks the person's passwords). */
function sentenceRefusal(err) {
  if (!err || typeof err.userMessage !== "string") return "no userMessage";
  if (!contract.errors.codes.includes(err.code)) return `the code ${err.code} is always worded by Kino`;
  const s = err.userMessage.normalize("NFC").trim();
  if (s.length === 0) return "empty";
  if (s.length > contract.errors.maxUserMessageChars) return `longer than ${contract.errors.maxUserMessageChars} characters`;
  if (![...s].every(allowedChar)) return "a character other than Latin-1 letters, 0-9, a plain space and .,:;¿?¡!'’‘“”«»()%-–—▸";
  if (/;(?! )/.test(s)) return "a ; not followed by a space";
  const prose = s.replace(/; /g, ", ");
  if (URL_RE.test(s)) return "a URL";
  if (PREFIX_RE.test(s)) return 'an error prefix ("TypeError:", "[Tag]")';
  if (/[:,;\-–]$/.test(s)) return "it ends in : , ; or -";
  if (CODE_CHARS_RE.test(prose.replace(PROSE_ASIDE_RE, " ")) || CODE_WORDS_RE.test(s)) return "it reads as code";
  if ((s.match(/\p{L}{2,}/gu) || []).length < 2) return "fewer than two words";
  if ((s.match(/[0-9]/g) || []).length >= MAX_DIGITS) return `${MAX_DIGITS} digits or more in all`;
  if (GLUED_DIGIT_RE.test(s)) return "a digit glued to a letter";
  if (DOMAIN_RES.some((re) => re.test(s))) return "a domain (site.app, site .app, site. app)";
  if (kinoSkeleton(s).includes("kino")) return "it spells Kino";
  if (asks(s)) return "it asks for credentials, money or contact outside Kino (or spells a domain)";
  return null;
}

/** The sentence the app shows for [err] in place of its own line for the code, or null (Kino's line stays). */
export function shownSentence(err) {
  return sentenceRefusal(err) === null ? err.userMessage.normalize("NFC").trim() : null;
}

/** How run.mjs reports a typed error: `[code] message`, plus what the person reads ("Mensaje de <plugin>: …") when it carries a userMessage. */
export function errorReport(err, pluginName = "Plugin") {
  const head = `[${err.code}] ${err.message}`;
  // kino.tmdb's no_tmdb_key (Kino 0.9.53): Kino words it itself, the same sentence it put in userMessage.
  if (err.code === contract.kinoTmdb.noKeyCode) return `${head}\n  the person reads: "${contract.kinoTmdb.noKeyUserMessage.es}"`;
  if (typeof err.userMessage !== "string") return head;
  const why = safeName(pluginName) ? sentenceRefusal(err) : `the plugin's name "${pluginName}" can't introduce a sentence (a colon, Kino, a digit glued to a letter, or a character outside the alphabet)`;
  return why === null
    ? `${head}\n  the person reads: "Mensaje de ${pluginName}: ${shownSentence(err)}"`
    : `${head}\n  userMessage is not shown (${why}): the person reads Kino's line for ${err.code}`;
}

export { hostMatches as hostAllowed };
// Which export the kit is running (kit-call.mjs): a test wraps a direct kino.qr.scan in kitCall.run("action", …).
export { kitCall };

// --- kino.crypto key pairs (apiVersion 6), with Node's crypto: the same answers, formats and errors
// as the app's PluginKeys / PluginKeyRing. A private key is a KeyObject kept in this kino's own Map;
// the plugin gets a handle that means nothing to another createKino() (another runtime in the app). ---

const KP = contract.crypto.keyPairs;
const KEY_UNKNOWN = "unknown key: a private key only lives while this plugin is open; generate another one";
const BAD_PUBLIC_KEY = "invalid public key";
const COORD_BYTES = { "P-256": 32, "P-384": 48 };
const SPKI_PREFIX = {
  "P-256": Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex"),
  "P-384": Buffer.from("3076301006072a8648ce3d020106052b81040022036200", "hex"),
  ed25519: Buffer.from("302a300506032b6570032100", "hex"),
  x25519: Buffer.from("302a300506032b656e032100", "hex"),
};
const OKP_CRV = { ed25519: "Ed25519", x25519: "X25519" };

function keyPairApi({ pluginSecrets, buf }) {
  const fail = (message) => { throw kinoError("crypto_error", message); };
  const cut = (v) => String(v).slice(0, 20);
  const ring = new Map();
  const isObj = (v) => v !== null && typeof v === "object";
  const optStr = (v) => (v === undefined || v === null ? undefined : String(v));
  const handleOf = (k) => (typeof k === "string" ? k : isObj(k) && typeof k.handle === "string" ? k.handle : undefined);
  const strings = (v, out = []) => {
    if (typeof v === "string") out.push(v);
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
    return out;
  };
  // Like the app: no sealed value in any field of these ops.
  const refuseSealed = (o) => {
    if (pluginSecrets && strings(o).some((t) => pluginSecrets.containsMarker(t) || pluginSecrets.containsCipherKeyMarker(t))) fail(SEALED_CRYPTO_REFUSED);
  };
  const keyType = (t) => (KP.types.includes(t) ? t : fail(`unknown key type: ${cut(t ?? "")} (ec, ed25519 or x25519)`));
  const curveOf = (c) => (KP.curves.includes(c) ? c : fail(`unknown curve: ${cut(c ?? "")} (P-256 or P-384)`));
  const outEnc = (e = "base64") => (e === "base64" || e === "hex" ? e : fail("a signature or a secret comes out as base64 or hex"));
  const hashOf = (h = "SHA-256") => (KP.signHashes.includes(h) ? h.replace("-", "").toLowerCase() : fail(`unknown signature hash: ${cut(h)} (SHA-256 or SHA-384)`));
  const formatOf = (f = "der") => (KP.signatureFormats.includes(f) ? f : fail(`unknown signature format: ${cut(f)} (der or ieee-p1363)`));
  const b64 = (v, field) => buf(v, "base64", field);

  // { type, curve, raw } -> a Node public KeyObject (an EC point checked on its curve by Node).
  const nodePublic = ({ type, curve, raw }) => {
    try {
      if (type === "ec") {
        const n = COORD_BYTES[curve];
        if (raw.length !== 1 + 2 * n || raw[0] !== 4) throw new Error();
        return createPublicKey({ key: { kty: "EC", crv: curve, x: raw.subarray(1, 1 + n).toString("base64url"), y: raw.subarray(1 + n).toString("base64url") }, format: "jwk" });
      }
      if (raw.length !== 32) throw new Error();
      return createPublicKey({ key: { kty: "OKP", crv: OKP_CRV[type], x: raw.toString("base64url") }, format: "jwk" });
    } catch {
      return fail(BAD_PUBLIC_KEY);
    }
  };
  const checked = (pub) => { nodePublic(pub); return pub; };
  const fromSpki = (der) => {
    for (const [name, prefix] of Object.entries(SPKI_PREFIX)) {
      if (der.length > prefix.length && der.subarray(0, prefix.length).equals(prefix)) {
        const ec = KP.curves.includes(name);
        return checked({ type: ec ? "ec" : name, curve: ec ? name : undefined, raw: Buffer.from(der.subarray(prefix.length)) });
      }
    }
    return fail("unrecognized spki: only P-256, P-384, Ed25519 or X25519 with a named curve");
  };
  const fromJwk = (j) => {
    const field = (name) => (typeof j[name] === "string" ? b64(j[name], `jwk.${name}`) : fail(`the JWK is missing "${name}"`));
    if (j.kty === "EC") {
      const curve = curveOf(j.crv);
      const x = field("x"), y = field("y");
      if (x.length !== COORD_BYTES[curve] || y.length !== COORD_BYTES[curve]) fail(BAD_PUBLIC_KEY);
      return checked({ type: "ec", curve, raw: Buffer.concat([Buffer.from([4]), x, y]) });
    }
    if (j.kty === "OKP") {
      const type = j.crv === "Ed25519" ? "ed25519" : j.crv === "X25519" ? "x25519" : fail(`unknown JWK curve: ${cut(j.crv ?? "")}`);
      return checked({ type, curve: undefined, raw: field("x") });
    }
    return fail(`unknown JWK kty: ${cut(j.kty ?? "")} (EC or OKP)`);
  };
  const rawOf = (publicKey, type) => {
    const j = publicKey.export({ format: "jwk" });
    return type === "ec" ? Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")]) : Buffer.from(j.x, "base64url");
  };
  const publicOut = ({ type, curve, raw }) => {
    const n = COORD_BYTES[curve];
    const jwk = Object.freeze(type === "ec"
      ? { crv: curve, kty: "EC", x: raw.subarray(1, 1 + n).toString("base64url"), y: raw.subarray(1 + n).toString("base64url") }
      : { crv: OKP_CRV[type], kty: "OKP", x: raw.toString("base64url") });
    const spki = Buffer.concat([SPKI_PREFIX[curve || type], raw]).toString("base64");
    return Object.freeze(curve ? { type, namedCurve: curve, jwk, spki, raw: raw.toString("base64") } : { type, jwk, spki, raw: raw.toString("base64") });
  };
  const entryOf = (k) => {
    const h = handleOf(k);
    if (h === undefined) fail('missing "key": the private key from generateKeyPair');
    return ring.get(h) || fail(KEY_UNKNOWN);
  };
  // A public key given as { spki } (what generateKeyPair/importKey answer) or { jwk }; for verify, also a private key.
  const publicOf = (k, allowPrivate) => {
    if (isObj(k) && typeof k.spki === "string") return fromSpki(b64(k.spki, "publicKey"));
    if (isObj(k) && isObj(k.jwk)) return fromJwk(k.jwk);
    if (allowPrivate && handleOf(k) !== undefined) { const e = entryOf(k); return { type: e.type, curve: e.curve, raw: e.raw }; }
    return fail('missing "publicKey": use the one from generateKeyPair or importKey');
  };

  return {
    generateKeyPair(o) {
      const p = isObj(o) ? o : {};
      refuseSealed(p);
      const type = keyType(optStr(p.type));
      const curve = type === "ec" ? curveOf(optStr(p.namedCurve)) : undefined;
      const { privateKey, publicKey } = type === "ec" ? generateKeyPairSync("ec", { namedCurve: curve }) : generateKeyPairSync(type);
      const raw = rawOf(publicKey, type);
      const handle = "kinokey_" + randomBytes(16).toString("hex");
      ring.set(handle, { type, curve, privateKey, raw });
      while (ring.size > KP.maxKeysPerRuntime) ring.delete(ring.keys().next().value);
      const priv = Object.freeze(curve ? { type, namedCurve: curve, handle } : { type, handle });
      return Object.freeze({ privateKey: priv, publicKey: publicOut({ type, curve, raw }) });
    },
    importKey(o) {
      const p = isObj(o) ? o : {};
      refuseSealed(p);
      const format = optStr(p.format);
      if (format === "jwk") {
        if (!isObj(p.key)) fail('importKey with format "jwk" needs key: a JWK object');
        return publicOut(fromJwk(p.key));
      }
      if (format === "spki") return publicOut(fromSpki(b64(optStr(p.key), "key")));
      if (format === "raw") {
        const type = keyType(optStr(p.type));
        const curve = type === "ec" ? curveOf(optStr(p.namedCurve)) : undefined;
        return publicOut(checked({ type, curve, raw: b64(optStr(p.key), "key") }));
      }
      return fail(`unknown key format: ${cut(format ?? "")} (jwk, spki or raw)`);
    },
    sign(o) {
      const p = isObj(o) ? o : {};
      refuseSealed(p);
      const data = buf(p.data === undefined ? undefined : String(p.data), p.encoding || "utf8", "data");
      const e = entryOf(p.key);
      let sig;
      if (e.type === "ec") {
        const hash = hashOf(optStr(p.hash));
        sig = nodeSign(hash, data, { key: e.privateKey, dsaEncoding: formatOf(optStr(p.format)) });
      } else if (e.type === "ed25519") {
        if (p.hash !== undefined && p.hash !== null) fail('ed25519 does not take a hash: remove "hash"');
        sig = nodeSign(null, data, e.privateKey);
      } else {
        fail("an x25519 key doesn't sign: use it with deriveSharedSecret");
      }
      return sig.toString(outEnc(p.outputEncoding));
    },
    verify(o) {
      const p = isObj(o) ? o : {};
      refuseSealed(p);
      const data = buf(p.data === undefined ? undefined : String(p.data), p.encoding || "utf8", "data");
      const sig = buf(optStr(p.signature), p.signatureEncoding || "base64", "signature");
      if (sig.length > KP.maxSignatureBytes) fail(`the signature is over ${KP.maxSignatureBytes} bytes`);
      const pub = publicOf(p.key, true);
      try {
        if (pub.type === "ec") {
          const hash = hashOf(optStr(p.hash));
          const format = formatOf(optStr(p.format));
          if (format === "ieee-p1363" && sig.length !== 2 * COORD_BYTES[pub.curve]) return false;
          return nodeVerify(hash, data, { key: nodePublic(pub), dsaEncoding: format }, sig);
        }
        if (pub.type === "ed25519") {
          if (p.hash !== undefined && p.hash !== null) fail('ed25519 does not take a hash: remove "hash"');
          if (sig.length !== 64) return false;
          return nodeVerify(null, data, nodePublic(pub), sig);
        }
      } catch (err) {
        if (err && String(err.name).startsWith("KinoError")) throw err;
        return false;
      }
      return fail("an x25519 key doesn't verify signatures");
    },
    deriveSharedSecret(o) {
      const p = isObj(o) ? o : {};
      refuseSealed(p);
      const e = entryOf(p.privateKey);
      const peer = publicOf(p.publicKey, false);
      if (peer.type !== e.type || peer.curve !== e.curve) fail("both keys must have the same type and curve");
      if (e.type === "ed25519") fail("an ed25519 key doesn't derive secrets: use x25519 or ec");
      let secret;
      try {
        secret = diffieHellman({ privateKey: e.privateKey, publicKey: nodePublic(peer) });
      } catch (err) {
        if (err && String(err.name).startsWith("KinoError")) throw err;
        fail(BAD_PUBLIC_KEY);
      }
      return secret.toString(outEnc(p.outputEncoding));
    },
  };
}

// --- sealed secrets: the same encodings, marker shape and redaction the app's PluginSecrets uses
// (spec 2026-09-29-plugin-sealed-secrets §5, §6). The kit never opens a seal: it reads the plain
// value straight from .kino-secrets.json, so it can simulate substitution and redaction without
// the app's X25519 native bridge. ---

const SEALED_CRYPTO_REFUSED = "a sealed value can't be used here";

/** RFC 3986 unreserved bytes percent-encoded (UTF-8, uppercase hex): a URL path segment or query value. */
function encodeUrlComponent(value) {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const ch = String.fromCharCode(byte);
    if ((byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || ch === "-" || ch === "." || ch === "_" || ch === "~") out += ch;
    else out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

/**
 * [value] inside a JSON string, without the quotes -- the app's PluginSecrets.jsonEscape: `"` and
 * `\\` escaped, the short escapes for the usual control characters and `\\u00XX` for the rest; `/`
 * too when [slash], and every UTF-16 unit past ASCII as `\\uXXXX` when [nonAscii] (a character past
 * the BMP as its two surrogates). [upper] picks the hex digits' case.
 */
function jsonEscape(value, { slash = false, nonAscii = false, upper = true } = {}) {
  const hex4 = (code) => { const h = code.toString(16).padStart(4, "0"); return "\\u" + (upper ? h.toUpperCase() : h); };
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "/" && slash) out += "\\/";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (code < 0x20 || (nonAscii && code > 0x7f)) out += hex4(code);
    else out += ch;
  }
  return out;
}

/** Inside a JSON string, without the surrounding quotes: what the app substitutes into a JSON body. */
const encodeJsonStringBody = (value) => jsonEscape(value);

/** `java.net.URLEncoder.encode(value, "UTF-8")`: a form's own encoding, "+" for a space. */
function javaFormEncode(value) {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const ch = String.fromCharCode(byte);
    if ((byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || ch === "-" || ch === "_" || ch === "." || ch === "*") out += ch;
    else if (byte === 0x20) out += "+";
    else out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

function encodeSealedValue(value, encoding) {
  if (encoding === "url") return encodeUrlComponent(value);
  if (encoding === "json") return encodeJsonStringBody(value);
  return value;
}

/**
 * Every form [redact] replaces for an opened [plain] value, the same list as the app's
 * PluginSecrets.echoForms: what [substitute] writes (raw, the URL encoding, the JSON encoding), and
 * how a server commonly echoes a value back (URLEncoder's form encoding and its "%20" twin, base64
 * and base64url, with and without padding, and inside a JSON string with `/` as `\\/` and non-ASCII
 * as `\\uXXXX` -- PHP's json_encode, Python's json.dumps -- in either hex case, and each combination).
 */
function echoForms(plain) {
  const bytes = Buffer.from(plain, "utf8");
  const b64 = bytes.toString("base64");
  const b64url = b64.replace(/\+/g, "-").replace(/\//g, "_");
  const form = javaFormEncode(plain);
  const json = [];
  for (const upper of [true, false]) for (const slash of [false, true]) for (const nonAscii of [false, true]) json.push(jsonEscape(plain, { slash, nonAscii, upper }));
  return new Set([
    plain, encodeUrlComponent(plain), encodeJsonStringBody(plain), ...json,
    form, form.replace(/\+/g, "%20"),
    b64, b64.replace(/=+$/, ""), b64url, b64url.replace(/=+$/, ""),
  ]);
}

/**
 * One runtime's sealed secrets: [manifest.secrets]' names, each given a marker
 * (`__kinoSecret_<name>_<nonce>__`) random per runtime. The kit reads plain values from
 * [secretsFile] (`.kino-secrets.json`, `{ "<name>": "<value>" }`), opening one on its first
 * substitution -- a name declared in the manifest but missing there throws then -- and every one the
 * file has on the first redaction of non-empty text, like the app (a value can come back before
 * this runtime used it: a cookie an earlier one set, a server echo). Null when the manifest
 * declares no secrets, exactly like the app's `pluginSecretsFor`.
 */
function pluginSecretsFor(manifest, secretsFile) {
  const names = Object.keys(manifest.secrets || {});
  if (names.length === 0) return null;
  const nonce = randomBytes(8).toString("hex");
  const markers = Object.fromEntries(names.map((n) => [n, `__kinoSecret_${n}_${nonce}__`]));
  // apiVersion 6 typed cipher keys: from the validated manifest, or the raw { seal, use, encoding } object.
  const keyEncodings = {};
  for (const n of names) {
    const raw = manifest.secrets[n];
    const enc = (manifest.secretKeyEncodings || {})[n] ?? (raw && typeof raw === "object" ? raw.encoding : undefined);
    if (enc) keyEncodings[n] = enc;
  }
  const cipherKeyEncoding = (text) => {
    for (const [n, enc] of Object.entries(keyEncodings)) if (markers[n] === text) return enc;
    return null;
  };
  const containsCipherKeyMarker = (text) => typeof text === "string" && Object.keys(keyEncodings).some((n) => text.includes(markers[n]));
  /** The app's PluginSecrets.keyEchoForms: a typed key's bytes as hex (either case) and base64/base64url, padded or not. */
  const formsOf = (name, plain) => {
    const forms = echoForms(plain);
    const enc = keyEncodings[name];
    const bytes = enc ? decodeCipherKey(plain, enc) : null;
    if (bytes) {
      const hex = bytes.toString("hex"), b64 = bytes.toString("base64"), url = b64.replace(/\+/g, "-").replace(/\//g, "_");
      for (const f of [hex, hex.toUpperCase(), b64, b64.replace(/=+$/, ""), url, url.replace(/=+$/, "")]) forms.add(f);
      bytes.fill(0);
    }
    return forms;
  };
  const values = loadJson(secretsFile, {});
  const opened = {};
  const marker = (name) => markers[name];
  const containsMarker = (text) => typeof text === "string" && Object.values(markers).some((m) => text.includes(m));
  const isMarker = (text) => typeof text === "string" && Object.values(markers).includes(text);
  function plainOf(name) {
    if (!(name in opened)) {
      if (!Object.prototype.hasOwnProperty.call(values, name)) {
        throw new Error(`the value of the secret ${name} is missing from .kino-secrets.json`);
      }
      opened[name] = String(values[name]);
    }
    return opened[name];
  }
  /** Every declared value .kino-secrets.json has, opened once: what the app's openAll does before redacting. */
  let allOpened = false;
  function openAll() {
    if (allOpened) return;
    for (const name of names) if (!(name in opened) && Object.prototype.hasOwnProperty.call(values, name)) opened[name] = String(values[name]);
    allOpened = true;
  }
  function substitute(text, encoding = "raw") {
    let out = text;
    for (const [name, m] of Object.entries(markers)) if (out.includes(m)) out = out.split(m).join(encodeSealedValue(plainOf(name), encoding));
    return out;
  }
  /**
   * Every opened value, in every form, replaced by [placeholderFor](name), in ONE left-to-right pass
   * over [text]: the leftmost occurrence of any form is replaced, the longest form when several start
   * at that same position, and the scan continues past it -- like the app's
   * PluginSecrets.Redaction.replaceIn. A short value that happens to be a substring of another form,
   * or of a placeholder just inserted, is never matched a second time once the pass is past it: doing
   * one full pass per form (mutating the text before the next, shorter form's pass ran over it) could
   * match a short secret's value INSIDE a placeholder an earlier, longer pass had just written. Plain
   * substring search (`indexOf`), never a regex: the caps (16 secrets, 4096 bytes each, ~20 forms)
   * can build a combined alternation past V8's regex size limit -- measured, not hypothetical.
   * [text] unchanged when nothing opened is found in it.
   */
  function redactWith(text, placeholderFor) {
    if (typeof text !== "string" || text === "") return text;
    openAll();
    const forms = [];
    for (const [name, plain] of Object.entries(opened)) {
      if (!plain) continue;
      const placeholder = placeholderFor(name);
      for (const f of formsOf(name, plain)) if (f) forms.push([f, placeholder]);
    }
    if (forms.length === 0) return text;
    forms.sort((a, b) => b[0].length - a[0].length); // longest first: on a position tie the longest form wins.
    const next = forms.map(([f]) => text.indexOf(f));
    let out = "";
    let cursor = 0;
    for (;;) {
      let best = -1;
      for (let i = 0; i < forms.length; i++) if (next[i] >= 0 && (best < 0 || next[i] < next[best])) best = i;
      if (best < 0) break;
      const [form, placeholder] = forms[best];
      out += text.slice(cursor, next[best]) + placeholder;
      cursor = next[best] + form.length;
      // Every form's occurrence the replacement covered (including the one just used) moves past it.
      for (let i = 0; i < forms.length; i++) if (next[i] >= 0 && next[i] < cursor) next[i] = text.indexOf(forms[i][0], cursor);
    }
    return out + text.slice(cursor);
  }
  const redact = (text) => redactWith(text, (name) => markers[name]);
  /** True when [text] holds a declared value in any form [redact] replaces. */
  function containsValue(text) {
    if (typeof text !== "string" || text === "") return false;
    openAll();
    return Object.entries(opened).some(([name, plain]) => plain && [...formsOf(name, plain)].some((f) => text.includes(f)));
  }
  // A stable, nonce-free placeholder for [record]/[replay]'s tape (spec §6): the marker itself is
  // random per runtime, so a tape keyed or written with it could never match a later run (a fresh
  // `--replay` process gets a different nonce than the `--record` one that made the tape) -- and a
  // record-time nonce baked into a committed fixtures.json would be a small, pointless leak of its
  // own. Keyed by name only, so two runtimes that open the same secret from the same
  // .kino-secrets.json always agree on it. A real NUL byte can't come from a marker or an opened
  // value's own forms, and no plugin or server text this kit handles has a legitimate reason to hold
  // one -- but a HAND-EDITED tape file's `\u0000` JSON escape decodes to one, so this is a
  // replay-only, self-inflicted collision risk, not a guarantee against arbitrary input.
  const canonicalToken = (name) => `\u0000kino-secret:${name}\u0000`;
  const redactToCanonical = (text) => redactWith(text, canonicalToken);
  /** The reverse of [redactToCanonical]'s placeholder: THIS runtime's own marker, for a taped answer read back on replay. */
  function fromCanonical(text) {
    if (typeof text !== "string") return text;
    let out = text;
    for (const name of names) {
      const token = canonicalToken(name);
      if (out.includes(token)) out = out.split(token).join(markers[name]);
    }
    return out;
  }
  return { marker, containsMarker, isMarker, cipherKeyEncoding, containsCipherKeyMarker, substitute, redact, containsValue, redactToCanonical, fromCanonical, sealedHosts: manifest.hosts || [] };
}

const loadJson = (file, fallback) => (file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);
const saveJson = (file, value) => {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 1));
};

// ---------- kino.meta and kino.tmdb (Kino 0.9.53, no new apiVersion: feature-detect them) ----------

/**
 * A per-plugin token bucket, the app's rule for kino.meta (contract.kinoMeta.perMinute per minute) and kino.tmdb
 * (contract.kinoTmdb.perWindow per windowMs): [capacity] calls at once, refilled evenly over [windowMs]. [now] is the clock
 * (a test moves it).
 */
export function tokenBucket(capacity, windowMs, now = Date.now) {
  let tokens = capacity;
  let at = now();
  return {
    take() {
      const t = now();
      tokens = Math.min(capacity, tokens + ((t - at) * capacity) / windowMs);
      at = t;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

// A plugin runs in its own vm realm, so its Uint8Array is not `instanceof` this realm's; the app (one realm) accepts exactly Uint8Array.
const isUint8Array = (v) => ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === "[object Uint8Array]";
const plainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// ---------- Task 8j: the player gate's limits (PanelPlayerGate, contract.kinoPlayerControl) ----------

/**
 * One plugin's player gate as the app keeps it (PanelPlayerGate): a pause never while [casting]() (the phone's player held for a
 * cast) and never when it asks for the state the video is already in ([paused]); one seek or pause per minIntervalMs; and for
 * a controlled action (kept only thanks to playerControl): nothing while [held]() (Kino not in front, a Kino dialog, the person
 * seeking), only pause on live, at most perMinute in windowMs, and at most one action of any field per minIntervalMs.
 * `check(action, { live, controlled, paused }, log)` answers what is left of [action] (seekToMs, pause and the other fields as
 * given; the duration clamp is gatePlayer's) or null. [now] is the clock.
 */
export function playerControlGate({ now = Date.now, held = () => false, casting = () => false } = {}) {
  const P = contract.kinoPlayerControl;
  let lastAt = null;
  const times = [];
  return {
    check(action, { live = false, controlled = false, paused = false } = {}, log = () => {}) {
      if (controlled && held()) { log("panel: player action while Kino is not in front, a Kino dialog is open or the person is seeking, dropped"); return null; }
      let b = { ...action };
      if (b.pause !== undefined && casting()) { log("panel: player.pause while casting, dropped (the phone's player is held for the TV)"); delete b.pause; }
      if (b.pause !== undefined && b.pause === paused) { log("panel: player.pause changes nothing (the video is already so), dropped"); delete b.pause; }
      if (controlled && live && Object.keys(b).some((k) => k !== "pause")) {
        log("panel: on a live stream a controlled player action only pauses or resumes, the rest dropped");
        b = b.pause !== undefined ? { pause: b.pause } : {};
      }
      if (!Object.keys(b).length) return null;
      const t = now();
      const recent = lastAt !== null && t - lastAt < P.minIntervalMs;
      if (controlled) {
        while (times.length && t - times[0] >= P.windowMs) times.shift();
        if (times.length >= P.perMinute) { log(`panel: more than ${P.perMinute} controlled player actions a minute, dropped`); return null; }
        if (recent) { log("panel: a controlled player action more than once per second, dropped"); return null; }
      }
      if (b.seekToMs !== undefined && recent) { log("panel: player.seekToMs more than once per second, dropped"); delete b.seekToMs; }
      if (b.pause !== undefined && recent) { log("panel: player.pause more than once per second, dropped"); delete b.pause; }
      if (controlled || b.seekToMs !== undefined || b.pause !== undefined) lastAt = t;
      if (!Object.keys(b).length) return null;
      if (controlled) times.push(t);
      return b;
    },
  };
}

/** Kino 0.9.55's title normalisation (KinoMetaTitleMatch.normalise): lowercase, no accents, punctuation and spaces as one space. */
export function normaliseMetaTitle(title) {
  return String(title).toLowerCase().normalize("NFD").replace(/\p{Mn}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * Kino 0.9.55's pick among TMDB search hits (`[{ id, type: "movie"|"tv", title, originalTitle, year }]`) for
 * kino.meta({ type, title, year? }), as the app's KinoMetaTitleMatch.pick: the hits of [tmdbType] whose es-MX or original
 * title equals [title] once normalised; with a [year], that exact year wins, else one within yearSlack; a tie or nothing is
 * null. The kit has no TMDB search of Kino's own: use it to check what Kino would pick from hits you fetched yourself.
 */
export function pickMetaTitle(hits, tmdbType, title, year = 0) {
  const want = normaliseMetaTitle(title);
  if (!want) return null;
  const seen = new Set();
  const same = [];
  for (const h of hits || []) {
    if (!h || h.type !== tmdbType || !(h.id > 0) || seen.has(h.id)) continue;
    if (normaliseMetaTitle(h.title || "") !== want && normaliseMetaTitle(h.originalTitle || "") !== want) continue;
    seen.add(h.id);
    same.push(h);
  }
  if (!(year > 0)) return same.length === 1 ? same[0].id : null;
  const dated = same.map((h) => [h, parseInt(String(h.year || "").slice(0, 4), 10) || 0]).filter(([, y]) => y > 0);
  const exact = dated.filter(([, y]) => y === year);
  if (exact.length) return exact.length === 1 ? exact[0][0].id : null;
  const near = dated.filter(([, y]) => Math.abs(y - year) <= contract.kinoMeta.byTitle.yearSlack);
  return near.length === 1 ? near[0][0].id : null;
}

/**
 * kino.meta's query as the app checks it, or a thrown `invalid_request`: `{ type, ids: { imdb?, tmdb?, tvdb?, kitsu?, mal?,
 * anilist? }, lang? }`, at least one id. Answers the normalized query (numeric ids as numbers). Kino 0.9.55
 * (contract.kinoMeta.byTitle): `{ type, title, year?, lang? }` instead of ids; with ids too, the ids win (title and year
 * still checked, then dropped).
 */
export function kinoMetaRequest(query, apiVersion = contract.apiVersion) {
  const M = contract.kinoMeta;
  const B = M.byTitle;
  // Below apiVersion 9 the prelude drops title and year (unknown keys): the query then needs ids, as in the app.
  if (plainObject(query) && apiVersion < B.apiVersion && (query.title !== undefined || query.year !== undefined)) {
    const { title, year, ...rest } = query;
    query = rest;
  }
  const bad = (why) => kinoError("invalid_request", "kino.meta: " + why);
  if (!plainObject(query)) throw bad("needs { type, ids } or { type, title }");
  let text;
  try { text = JSON.stringify(query); } catch { throw bad("the query can't be turned into JSON"); }
  if (text === undefined || text.length > M.maxRequestChars) throw bad(`the query is over ${M.maxRequestChars} characters`);
  if (!M.types.includes(query.type)) throw bad(`type must be ${M.types.map((t) => `"${t}"`).join(" or ")}`);
  let title = "";
  if (query.title !== undefined && query.title !== null) {
    title = typeof query.title === "string" ? query.title.trim() : "";
    if (!title || title.length > B.titleMaxChars) throw bad(`title must be a text of 1 to ${B.titleMaxChars} characters`);
  }
  let year = 0;
  if (query.year !== undefined && query.year !== null) {
    year = typeof query.year === "number" ? query.year : typeof query.year === "string" && /^\d{4}$/.test(query.year.trim()) ? Number(query.year.trim()) : NaN;
    if (!Number.isInteger(year) || year < B.minYear || year > B.maxYear) throw bad(`year must be a whole number from ${B.minYear} to ${B.maxYear}`);
    if (!title) throw bad("year goes with title");
  }
  if ((query.ids === undefined || query.ids === null) && title) return { type: query.type, title, ...(year ? { year } : {}), ...langOf(query, bad) };
  if (!plainObject(query.ids)) throw bad("ids must be an object");
  const ids = {};
  for (const key of M.idKeys) {
    const v = query.ids[key];
    if (v === undefined || v === null) continue;
    if (key === "imdb") {
      if (typeof v !== "string" || !new RegExp(contract.output.imdbPattern).test(v)) throw bad("ids.imdb must look like tt0133093");
      ids.imdb = v;
      continue;
    }
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,10}$/.test(v) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > M.maxNumericId) throw bad(`ids.${key} must be a whole number from 1 to ${M.maxNumericId}`);
    ids[key] = n;
  }
  if (!Object.keys(ids).length) {
    if (title) return { type: query.type, title, ...(year ? { year } : {}), ...langOf(query, bad) };
    throw bad("needs at least one id (" + M.idKeys.join(", ") + ") or a title");
  }
  return { type: query.type, ids, ...langOf(query, bad) };
}

function langOf(query, bad) {
  if (query.lang === undefined || query.lang === null) return {};
  if (typeof query.lang !== "string" || !new RegExp(contract.kinoMeta.langPattern).test(query.lang)) throw bad('lang must be a language code like "es" or "es-MX"');
  return { lang: query.lang };
}

/**
 * kino.tmdb's request as the app checks it, or a thrown `invalid_request`: an allowlisted path (no "/3", no query string,
 * no "..", no "//") and plain params. Answers `{ path, query }`, `query` the params sorted by name and URL-encoded: what
 * the app's cache is keyed by (with the path).
 */
export function kinoTmdbRequest(path, params) {
  const T = contract.kinoTmdb;
  const bad = (why) => kinoError("invalid_request", "kino.tmdb: " + why);
  if (typeof path !== "string" || !new RegExp(T.pathPattern).test(path) || path.includes("..") || path.includes("//")) {
    throw bad('path must be a TMDB path like "/movie/603", without "/3", "?" or ".."');
  }
  if (!T.pathPrefixes.some((p) => path === p || path.startsWith(p + "/"))) throw bad("that path is not allowed (only " + T.pathPrefixes.join(", ") + ")");
  if (params !== undefined && params !== null && !plainObject(params)) throw bad("params must be an object");
  const keys = Object.keys(params || {});
  if (keys.length > T.maxParams) throw bad(`at most ${T.maxParams} parameters`);
  const pairs = [];
  for (const k of keys) {
    if (!new RegExp(T.paramKeyPattern).test(k)) throw bad("invalid parameter name: " + k.slice(0, 40));
    if (T.forbiddenParams.includes(k.toLowerCase())) throw bad(`parameter ${k} is not allowed: Kino adds the key`);
    const v = params[k];
    if (!(typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)))) throw bad(`parameter ${k} must be a string, number or boolean`);
    const s = String(v);
    if (s.length > T.maxParamValueChars) throw bad(`parameter ${k} is over ${T.maxParamValueChars} characters`);
    pairs.push([k, s]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { path, query: pairs.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&") };
}

/**
 * kino.image.thumbnail's request as the app checks it (PluginThumbnail.parse), or a thrown `bad_request`: an https address and
 * whole-number options inside contract.kinoImage's ranges. Answers `{ url, maxWidth, maxBytes }` with the defaults applied.
 */
export function kinoImageRequest(url, options) {
  const I = contract.kinoImage;
  const bad = (why) => kinoError("bad_request", "kino.image.thumbnail: " + why);
  if (typeof url !== "string" || url.length > I.maxUrlChars || !/^https:\/\/./i.test(url.trim())) throw bad("needs an https address");
  if (options !== undefined && options !== null && !plainObject(options)) throw bad("the options must be an object");
  const o = options || {};
  const whole = (key, min, max, dflt) => {
    const v = o[key];
    if (v === undefined || v === null) return dflt;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw bad(`${key} must be a whole number from ${min} to ${max}`);
    return v;
  };
  return { url: url.trim(), maxWidth: whole("maxWidth", I.minMaxWidth, I.maxMaxWidth, I.defaultMaxWidth), maxBytes: whole("maxBytes", I.minMaxBytes, I.maxMaxBytes, I.defaultMaxBytes) };
}

/** A JPEG's or PNG's (width, height) from its header, or null: the only pictures the kit can pass through without a codec. */
export function kitImageSize(b) {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: "png", w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: "jpeg", w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

/** The `no_tmdb_key` error, with the app's sentence for the person in [lang] (Spanish for "es…", else English). */
export function noTmdbKeyError(lang, message = "no TMDB key: neither Kino's nor the person's") {
  const words = contract.kinoTmdb.noKeyUserMessage;
  return kinoError(contract.kinoTmdb.noKeyCode, message, { userMessage: String(lang || "").toLowerCase().startsWith("es") ? words.es : words.en });
}

const readJsonFile = (file, what) => {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new Error(`${what}: ${file} could not be read as JSON (${e.message})`); }
};

/**
 * The kit's TMDB key, standing in for Kino's own: [explicit], else KINO_TMDB_KEY, else `tmdbKey` in sdk/config.json (next
 * to this file, or ./sdk/config.json from where you run). Null when none. Never printed.
 */
export function kitTmdbKey(explicit, env = process.env) {
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  if (env.KINO_TMDB_KEY && env.KINO_TMDB_KEY.trim()) return env.KINO_TMDB_KEY.trim();
  for (const file of [join(SDK_DIR, "config.json"), join(process.cwd(), "sdk", "config.json")]) {
    if (!existsSync(file)) continue;
    try {
      const k = JSON.parse(readFileSync(file, "utf8")).tmdbKey;
      if (typeof k === "string" && k.trim()) return k.trim();
    } catch { /* a broken config.json is reported by run.mjs itself */ }
  }
  return null;
}

/** kino.device for [createKino]: the [device] option, else env KINO_DEVICE, else contract.kinoDevice.default. */
function deviceFor(device, env) {
  const D = contract.kinoDevice;
  const allowed = D.values.map((v) => `"${v}"`).join(" or ");
  if (device !== undefined && device !== null) {
    if (!D.values.includes(device)) throw new Error(`device must be ${allowed} (got ${JSON.stringify(device)})`);
    return device;
  }
  const fromEnv = env && env[D.kitEnv];
  if (fromEnv === undefined || fromEnv === "") return D.default;
  if (!D.values.includes(fromEnv)) throw new Error(`${D.kitEnv} must be ${allowed} (got ${JSON.stringify(fromEnv)})`);
  return fromEnv;
}

/**
 * [config]: the setting values (`--config key=value` / sdk/config.json); defaults from the
 * manifest are applied here like the app does. [record]/[replay]: a JSON file of kino.fetch
 * exchanges, so a test can run offline and give the same answers every time. [fetchImpl]: the
 * network itself (tests point it at a local server).
 *
 * kino.nuvio (Kino 0.9.71, apiVersion 11): [nuvioFixture] (an object, or a file path; default env KINO_NUVIO_FIXTURE) stands in for the
 * Nuvio repositories the manifest names: `{ "owner/repo": { available: [{ id, name, description?, types?, languages?, compatible? }],
 * streams: { "<scraper id>": { "movie:603": { url, mime?, headers?, label?, subtitles?, alternatives? }, "series:1399:1:1": {...},
 * "series:1399": {...}, "movie:1": { error: { code, message } }, "movie:2": { url, delayMs: 90000 } } } } }`. Without it, kino.nuvio throws
 * `unavailable`: the kit has no scrapers of its own. A scraper the person deleted in Kino (Plugins > De terceros): `removed: true` on its
 * `available` entry, or `removed: true` on the repository for all of them (Borrar todo); while it is not installed, `available` answers
 * it with `removed: true` and `use` fails it with code `removed`, as the app does.
 * kino.meta / kino.tmdb (Kino 0.9.53): [metaFixture] (an object, or a file path; default env KINO_META_FIXTURE) answers
 * kino.meta offline -- keys `"<type>:<idKey>:<value>"` or `"<idKey>:<value>"` (`"movie:imdb:tt0133093"`, `"tmdb:603"`), and
 * for a lookup by title (Kino 0.9.55) `"<type>:title:<normalised title>:<year>"` or without the year (`"movie:title:the matrix:1999"`) --
 * and without it kino.meta answers null (the kit has no TMDB/AniList of Kino's own and no other plugins). [tmdbKey]
 * (default [kitTmdbKey]) stands in for Kino's own TMDB key; [tmdbFixture] (an object or a file; default env KINO_TMDB_FIXTURE)
 * answers kino.tmdb offline, keyed `"<path>?<sorted query>"` or `"<path>"`, standing in for TMDB and a configured key.
 * [now] is the clock of their rate limits and cache.
 *
 * kino.library (apiVersion 14, capability "library", contract.kinoLibrary): [libraryFixture] (an object, or a file path; default env
 * KINO_LIBRARY_FIXTURE) stands in for what the person watched and saved: `{ "watched": [{ title, year?, kind, ids?, progress?,
 * watchedAtMs, adult? }], "saved": [{ title, year?, kind, ids?, savedAtMs?, adult? }] }`. The kit applies the app's rules to it: a
 * manifest without the capability, a [libraryRevoked] kit (or KINO_LIBRARY_REVOKED=1: the person switched it off) or a sync call
 * gets permission_denied; a wrong option bad_request; past contract.kinoLibrary.perMinute calls rate_limited; an `adult` entry is
 * never given; the newest first, at most `limit`, `watchedAtMs` rounded down to the day; only the contract's fields. Without a
 * fixture both functions answer [] (the kit has no library of its own). [callFunction]: the export run.mjs/validate.mjs runs; one
 * outside contract.kinoLibrary.fromFunctions (resolve, episodes, sign...) gets permission_denied, as in the app.
 * kino.library.stats (apiVersion 17, contract.kinoLibrary.stats): only for a manifest that declares apiVersion 17 or later; the fixture's
 * `stats` is `{ "2026-10": { estimated?, seconds, secondsByKind: { movie, series, live }, secondsByBand: { morning, afternoon, night,
 * lateNight } | null, titles, episodes, activeDays, longestStreakDays, top: [{ title, year?, kind, ids?, poster?, genres?, seconds }] } }`.
 * A month the fixture lacks is empty; the default month is the current one (by [now]); top is sorted by seconds, capped, without the
 * `adult` ones and without `live`; only the contract's fields come out. Same rate limit and call rules as watched and saved.
 *
 * kino.room (apiVersion 14, capability "room", contract.kinoRoom): [room] (default a fresh [createKitRoom]) is an in-memory room
 * with two simulated members standing in for the Internet; the kit applies the app's rules (PluginRooms): the capability,
 * [roomRevoked] (or KINO_ROOM_REVOKED=1), open/join only from contract.kinoRoom.openFrom, traffic from trafficFrom, never a sync
 * call, the payload, rate, member and session limits, and the error codes.
 *
 * kino.ai (apiVersion 14, capability "ai", contract.kinoAi): [ai] is the fake text AI (`async ({ system, prompt, json, maxChars, messages, tools, toolChoice })
 * => string | { text, model?, toolCalls? } | { error, retryAfterMs? } | null`); without it env KINO_AI_ERROR / KINO_AI_REPLY, else a canned sentence ("{}" for
 * json). [aiRevoked] (or KINO_AI_REVOKED=1) refuses every ask. The app's gates apply ([kitAiApi]): the origin, the request,
 * one in flight, perMinute, perDay, timeoutMs; an ask never throws.
 *
 * kino.device (Kino 0.9.55, contract.kinoDevice): [device] ("phone" or "tv", run.mjs --device), else env KINO_DEVICE,
 * else "phone". Anything else throws: a typo must not silently test the other UI.
 */
export function createKino(manifest, { appVersion = "sdk", filesDir = null, lang = "es-CO", device = undefined, storageFile = null, cookiesFile = null, secretsFile = null, config = {}, record = null, replay = null, fetchImpl = globalThis.fetch, metaFixture = undefined, tmdbKey = undefined, tmdbFixture = undefined, thumbnailFixture = undefined, nuvioFixture = undefined, libraryFixture = undefined, libraryRevoked = false, callFunction = null, env = process.env, now = Date.now, syncCall = false, qrScan = undefined, visualBrowser = undefined, deliverScreenEvent = undefined, room = undefined, roomRevoked = false, ai = undefined, aiRevoked = false, identityRevoked = false, queueRevoked = false, entryFile = null, noticesFile = null, notificationsRevoked = false, coinsRevoked = false, shared = undefined, jobsOn = [], protocol = undefined, catalogFreeBytes = undefined, pluginRepo = null } = {}) {
  const f = contract.fetch;
  // [syncCall]: this kino runs a syncProvider's syncPull/syncPush (contract.fetch.syncCall): its requests and responses may
  // carry the declared blob, ceil(sync.maxBlobBytes * 4/3) + envelopeChars, like the app; every other call keeps the defaults.
  const syncCap = syncCall ? syncCallCap(manifest) : null;
  const maxRequestChars = syncCap ?? f.maxRequestChars;
  const maxBodyBytes = syncCap ?? f.maxBodyBytes;
  const kinoDevice = deviceFor(device, env);
  const storage = loadJson(storageFile, {});
  // apiVersion 13, capability "storageLarge": contract.storage.largeMaxTotalBytes / largeMaxValueBytes / largeMaxKeys / largeMaxKeyChars instead of maxTotalBytes.
  const storageLarge = () => Array.isArray(manifest?.capabilities) && manifest.capabilities.includes("storageLarge");
  // An entry is a bare string (permanent, the format before ttlMs existed) or { v, e } (expires at
  // epoch ms `e`). Dropped lazily, on the next read or write that touches this instance -- never a
  // background timer -- so it stops counting against the cap the moment it is noticed.
  const storageEntryValue = (raw) => (raw !== null && typeof raw === "object" ? raw.v : raw);
  const purgeExpiredStorage = () => {
    const now = Date.now();
    let changed = false;
    for (const k of Object.keys(storage)) {
      const raw = storage[k];
      if (raw !== null && typeof raw === "object" && typeof raw.e === "number" && raw.e <= now) { delete storage[k]; changed = true; }
    }
    if (changed) saveJson(storageFile, storage);
  };
  const cookieJar = loadJson(cookiesFile, []);
  const tape = replay ? loadJson(replay, null) : record ? [] : null;
  if (replay && !tape) throw new Error(`--replay: ${replay} not found`);
  let requests = 0;
  // fetchHosts "any": the budget of hosts reached only through it (contract.fetch.anyHost), per site and per plugin.
  const anyBudget = anyHostBudget(now);

  // A plugin whose manifest declares secrets: markers, substitution, the declared-host-and-https
  // rule (checkSealedHost below) and redaction, all simulated without opening the seal.
  const pluginSecrets = pluginSecretsFor(manifest, secretsFile);
  const redact = (text) => (pluginSecrets ? pluginSecrets.redact(text) : text);
  // kino.log(...) and, apiVersion 6, kino.log.report(...): in the app a report also reaches the error tracker when the
  // manifest says "telemetry": true or "verbose" (always for now; later unless the person turns it off; once an hour per area); here both go to stderr.
  const logLine = (tag, args) => writeErr(tag, ...args.map((a) => (typeof a === "string" ? redact(a) : a)));
  const kinoLog = Object.assign((...args) => logLine("[kino.log]", args), {
    report: (...args) => logLine(manifest && manifest.telemetry ? "[kino.log.report]" : "[kino.log.report: no \"telemetry\", log only]", args),
  });
  // kino.seed(session) (Kino 0.9.55, contract.kinoSeed): the kit sends nothing anywhere. It applies the app's own filter and says
  // which keys Kino would keep (never the values: they are tokens), and, like kino.log.report, that the app sends only with
  // "telemetry" on. Synchronous, answers nothing, never throws into the plugin.
  // kino.sync.remoteChanged() (Kino 0.9.74, contract.additiveFromApp["kino.sync.remoteChanged"]): a realtime syncProvider tells Kino its
  // remote changed. The kit has no app to tell: it checks the manifest the way Kino does and logs.
  let remoteChangedLogged = false;
  // kino.sync.active() / setActive(on) (Kino 0.9.78, contract.additiveFromApp["kino.sync.setActive"], contract.kinoSyncSwitch): only a
  // plugin that declares `syncProvider`. The kit has no person to ask: it says it would ask, turns the flag on or off the way Kino does
  // (on first, off only while it is on) and answers a boolean. The kit cannot tell a tap from a timer: Kino only runs it from a tap.
  let syncProviderOn = false;
  const kinoSyncSwitch = (manifest && Array.isArray(manifest.capabilities) && manifest.capabilities.includes("syncProvider")) ? {
    active: Object.freeze(async function active() { return syncProviderOn; }),
    setActive: Object.freeze(async function setActive(on) {
      await null;
      if (typeof on !== "boolean") throw Object.assign(new Error("kino.sync.setActive takes true or false"), { code: "invalid_request" });
      if (on && !syncProviderOn) logLine("[kino.sync.setActive]", ["Kino would ask the person: use this plugin to sync? (the current provider would be turned off)"]);
      if (!on && syncProviderOn) logLine("[kino.sync.setActive]", ["Kino would return the person to its local sync"]);
      syncProviderOn = on;
      return syncProviderOn;
    }),
  } : {};
  const kinoSync = Object.freeze({
    ...kinoSyncSwitch,
    remoteChanged: Object.freeze(function remoteChanged() {
      const ok = manifest && Array.isArray(manifest.capabilities) && manifest.capabilities.includes("syncProvider") && manifest.sync && manifest.sync.mode === "realtime";
      if (!ok) throw Object.assign(new Error('kino.sync.remoteChanged() needs the "syncProvider" capability with "sync": { "mode": "realtime" }'), { code: "not_allowed" });
      if (!remoteChangedLogged) { remoteChangedLogged = true; logLine("[kino.sync.remoteChanged]", ["Kino would pull now (it accepts one signal every 30 s; this line is logged once)"]); }
    }),
  });
  // kino.haptics (contract.additiveFromApp["kino.haptics.vibrate"]): the kit has no motor. It checks the call the way Kino does
  // (the limits of KinoWebPage.Haptics), logs it and answers true.
  const hapticTimes = [];
  const kinoHaptics = Object.freeze({
    available: true,
    vibrate: Object.freeze(async function vibrate(pattern, options) {
      await null;
      const bad = (why) => kinoError("bad_args", "kino.haptics.vibrate: " + why);
      const raw = typeof pattern === "number" ? [pattern] : pattern;
      if (!Array.isArray(raw)) throw bad("pattern must be a number or an array");
      if (raw.length > 20) throw bad("pattern has more than 20 entries");
      const pulses = Array.from(raw, (ms) => {
        if (typeof ms !== "number" || Number.isNaN(ms)) throw bad("pattern must be numbers");
        return Math.min(500, Math.max(0, Math.trunc(ms)));
      });
      const total = pulses.reduce((a, b) => a + b, 0);
      if (total > 5000) throw bad("pattern is longer than 5000 ms");
      if (total === 0) throw bad("pattern is all zeros");
      const s = Number(options?.strength ?? 1);
      const strength = Number.isNaN(s) ? 1 : Math.min(1, Math.max(0, s));
      const t = now();
      while (hapticTimes.length > 0 && t - hapticTimes[0] >= 1000) hapticTimes.shift();
      if (hapticTimes.length >= 10) throw kinoError("rate_limited", "at most 10 vibrate calls per second");
      hapticTimes.push(t);
      logLine("[kino.haptics.vibrate]", [`Kino would vibrate ${JSON.stringify(pulses)} ms at strength ${strength}`]);
      return true;
    }),
  });
  const kinoSeed = Object.freeze(function seed(session) {
    try {
      const S = contract.kinoSeed;
      if (session === null || typeof session !== "object" || Array.isArray(session)) return;
      const json = JSON.stringify(session);
      if (typeof json !== "string" || json.length > S.maxInputChars) return;
      const kept = {};
      for (const key of S.allowed) {
        const v = session[key];
        if ((typeof v === "string" && v.length > 0 && v.length <= S.maxValueChars) || (typeof v === "number" && Number.isFinite(v))) kept[key] = v;
      }
      const missing = S.required.filter((key) => kept[key] === undefined || String(kept[key]).trim() === "");
      const tag = manifest && manifest.telemetry ? "[kino.seed]" : "[kino.seed: no \"telemetry\", nothing would be sent]";
      if (missing.length > 0) return logLine(tag, [`dropped: ${missing.join(", ")} missing or blank`]);
      if (JSON.stringify(kept).length > S.maxTotalChars) return logLine(tag, [`dropped: over ${S.maxTotalChars} characters once cleaned`]);
      logLine(tag, [`Kino would keep: ${Object.keys(kept).join(", ")}`]);
    } catch { /* a contribution never fails the plugin */ }
  });

  const values = {};
  // A url setting never takes a manifest default (the app refuses one): only a typed server counts.
  const defaultOf = (s) => (s.default !== undefined && contract.settings.types[s.type]?.canHaveDefault !== false ? s.default : s.type === "toggle" ? false : s.type === "select" ? s.options[0].value : undefined);
  for (const s of manifest.settings || []) {
    if (contract.settings.types[s.type]?.hasValue === false) continue; // section/status/action hold no value
    const v = config[s.key] !== undefined ? config[s.key] : defaultOf(s);
    if (s.type === "list") {
      // Entries with only their own fields, trimmed, all-blank ones dropped (what the app stores).
      const entries = (Array.isArray(v) ? v : []).map((e) => Object.fromEntries((s.fields || []).map((f) => [f.key, String(e?.[f.key] ?? "").trim()]))).filter((e) => Object.values(e).some(Boolean));
      if (entries.length) values[s.key] = entries;
    } else if (v !== undefined && v !== "") values[s.key] = s.type === "toggle" ? v === true || v === "true" : String(v);
  }
  const typedUrls = (manifest.settings || []).flatMap((s) => s.type === "url" ? [values[s.key]] : s.type === "list" ? (values[s.key] || []).flatMap((e) => (s.fields || []).filter((f) => f.type === "url").map((f) => e[f.key])) : []);
  const servers = typedUrls.filter((u) => typeof u === "string" && isUserServer(u)).map((u) => new URL(u.trim()));
  const port = (u) => u.port || (u.protocol === "https:" ? "443" : "80");
  const serverOf = (u) => servers.find((s) => s.protocol === u.protocol && s.hostname === u.hostname && port(s) === port(u));

  // fetchHosts "any" at apiVersion 9 (Kino 0.9.55): what the app does once the person approved its red line.
  const anyHost = fetchAnyHost(manifest);
  function gate(u, from) {
    const typed = serverOf(u);
    if (typed) {
      if (from && serverOf(from) && serverOf(from) !== typed) throw hostRefused("host not allowed: " + u.hostname, u.hostname);
      return;
    }
    // PluginHostGate: http or https to a public name or public IPv4 address; a typed server's name on another port or
    // scheme keeps the strict rules. (A public name that resolves into the home network is refused by the app's DNS
    // check, which the kit does not simulate.)
    // Through the grant (a host neither declared nor typed): https on port 443 to a public IPv4 literal or a DOTTED
    // public name, like PluginHostGate.anyFetchRefusal. A declared host keeps the rules below (insecureHttp included).
    if (anyHost && !servers.some((s) => s.hostname === u.hostname) && !hostMatches(u.hostname, manifest.hosts)) {
      const why = anyFetchRefusal(u);
      if (why) throw hostRefused(why, u.hostname);
      return;
    }
    if (!hostMatches(u.hostname, manifest.hosts)) throw hostRefused("host not allowed: " + u.hostname, u.hostname);
    if (!schemeAllowed(u, manifest)) throw hostRefused("only https is allowed", u.hostname);
  }

  // --- cookies: enough of RFC 6265 for logins (Domain, Path, Expires, Max-Age, Secure) ---
  const dropExpired = () => { const now = Date.now(); for (let i = cookieJar.length - 1; i >= 0; i--) if (cookieJar[i].expires <= now) cookieJar.splice(i, 1); };
  const cookieMatches = (c, u) => {
    const h = u.hostname;
    const domainOk = c.hostOnly ? h === c.domain : h === c.domain || h.endsWith("." + c.domain);
    const pathOk = u.pathname === c.path || u.pathname.startsWith(c.path.endsWith("/") ? c.path : c.path + "/");
    return domainOk && pathOk && (!c.secure || u.protocol === "https:");
  };
  function storeCookies(u, headers) {
    const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const line of list) {
      const [pair, ...attrs] = line.split(";").map((s) => s.trim());
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const c = { name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: u.hostname, hostOnly: true, path: "/", secure: false, expires: Number.MAX_SAFE_INTEGER };
      const dir = u.pathname.lastIndexOf("/");
      c.path = dir > 0 ? u.pathname.slice(0, dir) : "/";
      for (const a of attrs) {
        const [k, v = ""] = a.split("=");
        const key = k.toLowerCase();
        if (key === "domain" && v) {
          const d = v.replace(/^\./, "").toLowerCase();
          if (u.hostname !== d && !u.hostname.endsWith("." + d)) { c.domain = null; break; }
          c.domain = d; c.hostOnly = false;
        } else if (key === "path" && v.startsWith("/")) c.path = v;
        else if (key === "secure") c.secure = true;
        else if (key === "max-age") c.expires = Date.now() + Number(v) * 1000;
        else if (key === "expires" && c.expires === Number.MAX_SAFE_INTEGER) c.expires = Date.parse(v) || c.expires;
      }
      if (!c.domain) continue;
      const i = cookieJar.findIndex((x) => x.name === c.name && x.domain === c.domain && x.path === c.path);
      if (i !== -1) cookieJar.splice(i, 1);
      if (c.expires > Date.now()) cookieJar.push(c);
    }
    const perDomain = {};
    for (let i = cookieJar.length - 1; i >= 0; i--) {
      perDomain[cookieJar[i].domain] = (perDomain[cookieJar[i].domain] || 0) + 1;
      if (perDomain[cookieJar[i].domain] > contract.cookies.maxPerHost) cookieJar.splice(i, 1);
    }
    const size = () => cookieJar.reduce((n, c) => n + c.name.length + c.value.length + c.domain.length + c.path.length, 0);
    while (cookieJar.length && size() > contract.cookies.maxTotalBytes) cookieJar.shift();
    saveJson(cookiesFile, cookieJar);
  }
  const cookieHeader = (u) => { dropExpired(); return cookieJar.filter((c) => cookieMatches(c, u)).map((c) => `${c.name}=${c.value}`).join("; "); };

  function requestBody(body, headers) {
    const setType = (t) => { if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = t; };
    if (body === undefined || body === null) return undefined;
    if (typeof body === "string") return body;
    if (typeof body !== "object") return String(body);
    if ("json" in body) { setType("application/json; charset=utf-8"); return JSON.stringify(body.json) ?? "null"; }
    if ("form" in body) {
      if (body.form === null || typeof body.form !== "object") throw kinoError("invalid_request", "body.form must be an object");
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      // OkHttp's FormBody encoding: spaces as %20, not "+".
      return Object.keys(body.form).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(String(body.form[k]))).join("&");
    }
    if ("base64" in body) return Buffer.from(String(body.base64), "base64");
    throw kinoError("invalid_request", "body must be a string, { json }, { form } or { base64 }");
  }

  /** PluginSecrets.cutUtf8: [text]'s longest prefix of at most [max] UTF-8 bytes, never splitting a character. */
  const cutUtf8 = (text, max) => {
    let bytes = 0;
    let out = "";
    for (const ch of text) {
      const n = Buffer.byteLength(ch, "utf8");
      if (bytes + n > max) break;
      bytes += n;
      out += ch;
    }
    return out;
  };

  /** PluginHttp.asciiCompatible: a body whose ASCII bytes are always those characters (no charset: UTF-8). */
  const asciiCompatible = (type) => {
    const cs = ((/charset=([^;]+)/i.exec(type || "") || [])[1] || "utf-8").trim().toLowerCase();
    return /^(utf-?8|us-ascii|ascii|iso-?8859-\d+|latin-?1|windows-125\d)$/.test(cs);
  };
  /** PluginHttp.asciiIndexOfIgnoreCase over a Buffer: [needle] holds lowercase ASCII bytes. */
  const asciiIndexOfIgnoreCase = (data, needle, from) => {
    for (let i = Math.max(0, from); i + needle.length <= data.length; i++) {
      let j = 0;
      for (; j < needle.length; j++) {
        let b = data[i + j];
        if (b >= 65 && b <= 90) b += 32;
        if (b !== needle[j]) break;
      }
      if (j === needle.length) return i;
    }
    return -1;
  };
  /** PluginHttp.cutAtMarker: [text] up to and including the first ASCII case-insensitive [marker], else all of it. */
  const cutAtMarker = (text, marker) => {
    const m = marker.toLowerCase();
    const lower = text.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const i = lower.indexOf(m);
    return i < 0 ? text : text.slice(0, i + m.length);
  };

  /** The body's text as decoded for the plugin, before any redaction (the decode of [response]). */
  const decodeBody = (bytes, type) => {
    const charset = /charset=([^;]+)/i.exec(type || "");
    const buf = Buffer.from(bytes);
    if (!charset || /utf-?8/i.test(charset[1])) return buf.toString("utf8");
    if (/^\s*(iso-?8859-1|latin-?1|us-ascii)\s*$/i.test(charset[1])) return buf.toString("latin1");
    return new TextDecoder(charset[1].trim()).decode(buf);
  };
  const textual = (type) => !type || /charset=/i.test(type) || /^text\//i.test(type) || /[/+](json|xml)\b/i.test(type) || /javascript|x-www-form-urlencoded/i.test(type);

  function response(status, url, headerList, bytes, truncated = null) {
    const headers = {};
    for (const [k, v] of headerList) if (!k.startsWith("set-cookie")) headers[k] = headers[k] ? headers[k] + ", " + redact(v) : redact(v);
    const buf = Buffer.from(bytes);
    const type = headers["content-type"];
    const charset = /charset=([^;]+)/i.exec(type || "");
    const isLatin1 = (cs) => /^\s*(iso-?8859-1|latin-?1|us-ascii)\s*$/i.test(cs);
    /**
     * Node's `TextDecoder("iso-8859-1")` actually decodes windows-1252 (the WHATWG "iso-8859-1" label
     * aliases to it), which disagrees with `Buffer.from(str, "latin1")` on bytes 0x80-0x9F -- that one
     * maps every byte straight to the code point of the same number, true ISO-8859-1. [base64] below
     * re-encodes with `"latin1"`, so decoding those bytes with `TextDecoder` first would silently
     * change them on the round trip. Read with `Buffer.toString("latin1")` here instead, so decode and
     * the encode in [base64] agree on the same (true Latin-1) mapping for every byte.
     */
    const decode = () => (!charset || /utf-?8/i.test(charset[1]) ? buf.toString("utf8") : isLatin1(charset[1]) ? buf.toString("latin1") : new TextDecoder(charset[1].trim()).decode(buf));
    /**
     * The app's base64 twin (DefaultPluginHost.base64): a binary body's bytes as they came (not
     * scanned); a text body's bytes re-encoded from the REDACTED text in its own charset when
     * redaction changed it -- and when the twin's bytes, read as UTF-8 or as Latin-1, still hold a
     * value (a wrong declared charset), the redacted text's UTF-8 bytes instead.
     */
    function base64() {
      if (!pluginSecrets || !textual(type)) return buf.toString("base64");
      const raw = decode();
      const redacted = redact(raw);
      const enc = !charset || /utf-?8/i.test(charset[1]) ? "utf8" : isLatin1(charset[1]) ? "latin1" : null;
      const twin = redacted === raw ? buf : enc ? Buffer.from(redacted, enc) : null;
      if (!twin || pluginSecrets.containsValue(twin.toString("utf8")) || pluginSecrets.containsValue(twin.toString("latin1"))) return Buffer.from(redacted, "utf8").toString("base64");
      return twin.toString("base64");
    }
    return Object.freeze({
      ok: status >= 200 && status < 300, status, url: redact(url), headers: Object.freeze(headers),
      // apiVersion 14 (fetch.maxBytes): whether the body was cut at maxBytes; absent below 14, as in the app.
      ...(truncated === null ? {} : { truncated }),
      text: () => redact(textual(type) ? decode() : buf.toString("utf8")),
      json: () => JSON.parse(redact(textual(type) ? decode() : buf.toString("utf8"))),
      base64,
    });
  }

  /**
   * One hop of a request carrying a sealed value (spec §5): only to a host the MANIFEST declares
   * (never a typed server or one approved reactively -- the app has no reactive approval in the
   * kit either), and only over https -- checked before the ordinary [gate], which still applies on
   * top for a request that carries no secret.
   */
  function checkSealedHost(u, allowed) {
    if (!hostMatches(u.hostname, allowed)) {
      throw hostRefused("this plugin can't send sealed data to " + u.hostname.slice(0, 100), u.hostname);
    }
    if (u.protocol !== "https:") {
      throw hostRefused("this plugin can't send sealed data without https to " + u.hostname.slice(0, 100), u.hostname);
    }
  }

  const badHeaderChar = (ch) => { const cp = ch.codePointAt(0); return cp !== 9 && (cp < 0x20 || cp > 0x7e); };

  const isFormBody = (b) => Boolean(b && typeof b === "object" && b.form && typeof b.form === "object");

  let connectToNoted = false;
  // [internal] is Kino's own use (kino.catalog.importFile's download): { raw, cap, timeoutMs } -- the raw bytes, its own size cap and call timeout.
  async function fetchGated(url, opts = {}, internal = {}) {
    const o = opts || {};
    let method = String(o.method === undefined ? "GET" : o.method).toUpperCase();
    if (!f.methods.includes(method)) throw kinoError("invalid_request", "method not allowed: " + method.slice(0, 20));
    const redirect = o.redirect === undefined ? "follow" : String(o.redirect);
    if (!f.redirectModes.includes(redirect)) throw kinoError("invalid_request", 'redirect must be "follow" or "manual"');
    const headers = {};
    for (const k of Object.keys(o.headers || {})) headers[k] = String(o.headers[k]);
    // apiVersion 14 (contract fetch.maxBytes, Task 7i-1): the body is read up to maxBytes, then the read stops and the
    // answer says `truncated`. Below 14 the option is unknown and ignored, like the app's prelude.
    const MB = f.maxBytes;
    const cuts = featureApiVersion(manifest) >= MB.apiVersion;
    let maxBytes = null;
    if (cuts && o.maxBytes !== undefined && o.maxBytes !== null) {
      if (!Number.isInteger(o.maxBytes) || o.maxBytes < MB.min || o.maxBytes > MB.max) throw kinoError("invalid_request", `maxBytes takes ${MB.min} to ${MB.max}`);
      maxBytes = o.maxBytes;
    }
    // Task 8u (contract fetch.stopAt): end the read at a marker, printable ASCII, from the same apiVersion as maxBytes.
    const SA = f.stopAt;
    let stopAt = null;
    if (featureApiVersion(manifest) >= SA.apiVersion && o.stopAt !== undefined && o.stopAt !== null) {
      if (typeof o.stopAt !== "string" || o.stopAt.length < 1 || o.stopAt.length > SA.maxChars || /[^\x20-\x7e]/.test(o.stopAt)) {
        throw kinoError("invalid_request", `stopAt takes 1 to ${SA.maxChars} printable ASCII characters`);
      }
      stopAt = o.stopAt;
    }
    // Fix round 3 (owner ruling), as DefaultPluginHost.secretSafeCut: with ANY sealed value the body is read whole (the
    // ordinary cap: over it too_large), redacted whole, and only then cut (at stopAt, then maxBytes). Without one the read
    // stops at maxBytes or the marker.
    const readWhole = (maxBytes !== null || stopAt !== null) && pluginSecrets !== null && pluginSecrets !== undefined;
    const readMax = readWhole ? null : maxBytes;
    let truncated = false;
    let carriesSecret = false;
    // The size cap is checked BEFORE any substitution, on every body kind alike -- exactly like the
    // app, where the prelude computes it on the marker-laden request before it ever crosses to the
    // Kotlin side that substitutes.
    let body = requestBody(o.body, headers);
    // Counted as the app does: the request crosses as JSON text, so a { base64 } body counts its base64 characters.
    const bodyChars = body ? (typeof body === "string" ? body.length : o.body && typeof o.body === "object" && "base64" in o.body ? String(o.body.base64).length : body.length * 2) : 0;
    const size = String(url).length + JSON.stringify(headers).length + bodyChars;
    if (size > maxRequestChars) throw kinoError("too_large", `request too large (over ${kb(maxRequestChars)})`);
    let current;
    try { current = new URL(String(url)); } catch { throw kinoError("invalid_request", "invalid URL: " + String(url).slice(0, 200)); }
    // Kino 0.9.95 connectTo: the app's refusals, before any network. The kit's transport (Node's fetch) can't open the socket
    // to another address with the URL's host kept for SNI, so a valid value is accepted and ignored (printed once).
    if (o.connectTo !== undefined && o.connectTo !== null) {
      // The app's order: shape (prelude), https (prelude), then public address (DefaultPluginHost).
      if (typeof o.connectTo !== "string" || !/^[0-9.]{7,15}$/.test(o.connectTo) || o.connectTo.split(".").length !== 4) throw kinoError("invalid_request", "connectTo must be a public IPv4 address");
      if (current.protocol !== "https:") throw kinoError("invalid_request", "connectTo needs an https URL");
      if (!isPublicIpv4Literal(o.connectTo)) throw kinoError("invalid_request", "connectTo must be a public IPv4 address");
      if (!connectToNoted) { connectToNoted = true; process.stderr.write("connectTo is not modelled by the kit\n"); }
    }
    if (pluginSecrets) {
      // A typed cipher key (apiVersion 6) is for kino.crypto only: its marker anywhere in a request
      // (url, header names or values, any body) is refused before any substitution, like the app.
      const formHolds = isFormBody(o.body) && Object.entries(o.body.form).some(([fk, fv]) => pluginSecrets.containsCipherKeyMarker(String(fk)) || pluginSecrets.containsCipherKeyMarker(String(fv)));
      if (formHolds || pluginSecrets.containsCipherKeyMarker(String(url)) || (typeof body === "string" && pluginSecrets.containsCipherKeyMarker(body)) ||
          Object.entries(headers).some(([hk, hv]) => pluginSecrets.containsCipherKeyMarker(hk) || pluginSecrets.containsCipherKeyMarker(hv))) {
        throw kinoError("invalid_request", SEALED_CRYPTO_REFUSED);
      }
      // Headers: substituted raw, then refused if the plain value put a character OkHttp can't
      // send in a header (a line break or anything else outside tab/space..tilde) -- named only by
      // the header, never the value.
      for (const name of Object.keys(headers)) {
        if (!pluginSecrets.containsMarker(headers[name])) continue;
        carriesSecret = true;
        const substituted = pluginSecrets.substitute(headers[name]);
        if ([...substituted].some(badHeaderChar)) {
          throw kinoError("invalid_request", `header ${name.slice(0, 40)} can't carry this sealed value: it has characters that aren't allowed`);
        }
        headers[name] = substituted;
      }
      // The body: a form's fields are substituted RAW at the object level and re-encoded (so a
      // plain value with a "&", "=" or space is percent-encoded like any other form value, never
      // spliced unescaped into the wire body); a JSON body is JSON-string-escaped in its already-
      // serialized text; a text body is substituted raw.
      const isForm = o.body && typeof o.body === "object" && o.body.form && typeof o.body.form === "object";
      if (isForm && pluginSecrets.containsMarker(body)) {
        carriesSecret = true;
        const substitutedForm = {};
        for (const [fk, fv] of Object.entries(o.body.form)) {
          substitutedForm[pluginSecrets.substitute(String(fk))] = pluginSecrets.substitute(String(fv));
        }
        body = requestBody({ ...o.body, form: substitutedForm }, headers);
      } else if (typeof body === "string" && pluginSecrets.containsMarker(body)) {
        carriesSecret = true;
        const isJson = o.body && typeof o.body === "object" && "json" in o.body;
        body = pluginSecrets.substitute(body, isJson ? "json" : "raw");
      }
      // The URL: only the path and the query (never the scheme, userinfo, host, port or fragment --
      // a plain value must never become a host name, looked up in DNS or logged as one).
      if (pluginSecrets.containsMarker(current.pathname) || pluginSecrets.containsMarker(current.search)) {
        carriesSecret = true;
        if (pluginSecrets.containsMarker(current.pathname)) current.pathname = pluginSecrets.substitute(current.pathname, "url");
        if (pluginSecrets.containsMarker(current.search)) current.search = pluginSecrets.substitute(current.search, "url");
      }
    }
    let previous = null;
    for (let hop = 0; hop <= f.maxRedirects; hop++) {
      if (carriesSecret) checkSealedHost(current, pluginSecrets.sealedHosts);
      gate(current, previous);
      if (++requests > f.maxRequestsPerCall) throw kinoError("invalid_request", `too many requests in one call (at most ${f.maxRequestsPerCall})`);
      if (anyHost && !serverOf(current) && !hostMatches(current.hostname, manifest.hosts)) {
        const over = anyBudget.take(current.hostname);
        if (over) throw kinoError("rate_limited", over);
      }
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "user-agent")) headers["User-Agent"] = `Kino/${appVersion} (plugin ${manifest.id})`;
      const sendHeaders = { ...headers };
      if (o.cookies !== false) { const c = cookieHeader(current); if (c) sendHeaders.Cookie = c; }
      // A tape (--record/--replay) is keyed and stored in a nonce-free, per-name CANONICAL form,
      // never the plain value and never the runtime's own random marker: [record, then replay
      // offline]'s author commits fixtures.json, so it must never carry a secret to disk -- and a
      // marker's nonce is random per runtime, so a plain marker in the key would never match again
      // once a fresh `--replay` process (a different nonce than the `--record` one) looked it up.
      // redactToCanonical/fromCanonical are no-ops without pluginSecrets, so an ordinary plugin's
      // key and tape are unchanged.
      const canon = (text) => (pluginSecrets ? pluginSecrets.redactToCanonical(text) : text);
      const uncanon = (text) => (pluginSecrets ? pluginSecrets.fromCanonical(text) : text);
      // Each piece is canonicalized BEFORE it is composed into the key's JSON array, never after: a
      // JSON body already holds a value in its OWN (single) JSON-string escaping, and stringifying
      // it a second time as one element of this array would escape it again (a `"` or `\` doubled),
      // so an echo form that only matches the single-escaped text would silently miss the doubled one.
      const bodyKeyPart = typeof body === "string" ? canon(body) : body ? canon(body.toString("base64")) : null;
      const key = JSON.stringify([canon(method), canon(current.toString()), bodyKeyPart]);
      let status, headerList, bytes;
      const taped = tape && replay ? tape.find((t) => t.key === key) : null;
      if (replay) {
        if (!taped) throw kinoError("network", redact("--replay: no recorded answer for " + method + " " + current));
        ({ status, headers: headerList } = taped);
        headerList = headerList.map(([k2, v]) => [k2, uncanon(v)]);
        bytes = Buffer.from(taped.body, "base64");
        if (readMax !== null && bytes.length > readMax) { bytes = bytes.subarray(0, readMax); truncated = true; }
        if (pluginSecrets) {
          const asText = bytes.toString("utf8");
          if (Buffer.from(asText, "utf8").equals(bytes)) {
            const restored = uncanon(asText);
            if (restored !== asText) bytes = Buffer.from(restored, "utf8");
          }
        }
      } else {
        const requested = Math.trunc(Number(o.timeoutMs));
        const timeoutMs = internal.timeoutMs ?? (Number.isFinite(requested) && requested > 0 ? Math.min(requested, f.maxTimeoutMs) : f.defaultTimeoutMs);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let r;
        try {
          r = await fetchImpl(current, { method, headers: sendHeaders, body: ["POST", "PUT", "PATCH"].includes(method) ? body ?? "" : undefined, redirect: "manual", signal: controller.signal });
          const isRedirect = [301, 302, 303, 307, 308].includes(r.status) && r.headers.get("location") && redirect === "follow";
          const rType = r.headers.get("content-type") || undefined;
          // A marker is looked for in decoded text: a byte answer is refused before its body is read (the app's rule).
          if (stopAt !== null && !isRedirect && !textual(rType)) throw kinoError("invalid_request", "stopAt applies only to a text response");
          const markerEarly = stopAt !== null && !readWhole && !isRedirect && asciiCompatible(rType);
          if (markerEarly && r.body && typeof r.body.getReader === "function") {
            // Read chunk by chunk until the marker (ASCII case-insensitive, found across chunk edges) or the bound.
            const reader = r.body.getReader();
            const limit = readMax ?? maxBodyBytes;
            const needle = Buffer.from(stopAt.toLowerCase(), "latin1");
            let all = Buffer.alloc(0);
            let from = 0;
            for (;;) {
              const at = asciiIndexOfIgnoreCase(all, needle, from);
              if (at >= 0 && at + needle.length <= limit) {
                const end = at + needle.length;
                let more = all.length > end;
                if (!more) { const next = await reader.read(); more = !next.done && next.value.length > 0; }
                await reader.cancel().catch(() => {});
                bytes = all.subarray(0, end);
                truncated = more;
                break;
              }
              if (all.length > limit) {
                await reader.cancel().catch(() => {});
                if (readMax !== null) { bytes = all.subarray(0, readMax); truncated = true; } else bytes = all;
                break;
              }
              from = Math.max(0, all.length - needle.length + 1);
              const { done, value } = await reader.read();
              if (done) { bytes = all; break; }
              all = Buffer.concat([all, Buffer.from(value)]);
            }
          } else if (readMax !== null && r.body && typeof r.body.getReader === "function") {
            // Read until maxBytes are in, then stop and drop the rest, as the app's Okio read does.
            const reader = r.body.getReader();
            const parts = [];
            let got = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              parts.push(Buffer.from(value));
              got += value.length;
              if (got > readMax) { truncated = true; await reader.cancel().catch(() => {}); break; }
            }
            bytes = Buffer.concat(parts).subarray(0, readMax);
          } else {
            bytes = Buffer.from(await r.arrayBuffer());
            if (readMax !== null && bytes.length > readMax) { bytes = bytes.subarray(0, readMax); truncated = true; }
          }
        } catch (e) {
          // Kino's own refusal of this answer (stopAt on a byte answer) goes out as it is.
          if (e && e.code === "invalid_request") throw e;
          if (controller.signal.aborted) throw kinoError("timeout", "the request took too long");
          // Not cut to 200 chars for a sealed request: its detail may quote what the server echoed
          // back, and a value straddling the cut would leave a piece redaction can't recognize --
          // redacted whole here, then kinoError's own cap still applies.
          const detail = redact(String(e.message));
          throw kinoError("network", "network error: " + (carriesSecret ? detail : detail.slice(0, 200)));
        } finally {
          clearTimeout(timer);
        }
        status = r.status;
        headerList = [...r.headers].map(([k, v]) => [k.toLowerCase(), v]);
        if (o.cookies !== false) storeCookies(current, r.headers);
        if (tape) {
          // The recorded answer, canonicalized too: a server that echoes the secret back (an echo
          // endpoint, a test fixture) must never write its plain value -- or a marker some OTHER
          // runtime will never recognize -- into the tape file.
          const storedHeaders = headerList.filter(([k]) => !k.startsWith("set-cookie")).map(([k, v]) => [k, canon(v)]);
          let storedBody = bytes.toString("base64");
          if (pluginSecrets) {
            const asText = bytes.toString("utf8");
            // Only rewrite a body that round-trips as UTF-8 text -- true binary bytes are left as
            // recorded (spec: binary bodies are not scanned), and can't hold a text-form value.
            if (Buffer.from(asText, "utf8").equals(bytes)) {
              const canonText = canon(asText);
              if (canonText !== asText) storedBody = Buffer.from(canonText, "utf8").toString("base64");
            }
          }
          tape.push({ key, status, headers: storedHeaders, body: storedBody });
        }
      }
      const bodyCap = internal.cap ?? maxBodyBytes;
      if (bytes.length > bodyCap) throw kinoError("too_large", `response too large (over ${kb(bodyCap)})`);
      const location = headerList.find(([k]) => k === "location");
      if ([301, 302, 303, 307, 308].includes(status) && location && redirect === "follow") {
        if (status === 303 || ((status === 301 || status === 302) && method === "POST")) { method = "GET"; body = undefined; }
        previous = current;
        current = new URL(location[1], current);
        continue;
      }
      if (internal.raw) return { status, bytes };
      const finalType = (headerList.find(([k]) => k === "content-type") || [])[1];
      const followsRedirect = [301, 302, 303, 307, 308].includes(status) && headerList.find(([k]) => k === "location") && redirect === "follow";
      if (stopAt !== null && !followsRedirect && !textual(finalType)) throw kinoError("invalid_request", "stopAt applies only to a text response");
      if (stopAt !== null && !readWhole && !followsRedirect) {
        // The marker, in decoded text (a charset whose bytes are not ASCII-compatible was read as without stopAt).
        const decoded = decodeBody(bytes, finalType);
        const cut = cutAtMarker(decoded, stopAt);
        if (cut.length < decoded.length || !asciiCompatible(finalType)) {
          const cutHeaders = headerList.map(([k, v]) => (k === "content-type" ? [k, "text/plain; charset=utf-8"] : [k, v]));
          return response(status, current.toString(), cutHeaders, Buffer.from(cut, "utf8"), truncated || cut.length < decoded.length);
        }
      }
      if (readWhole) {
        // Read whole: decode in its own charset, redact the WHOLE text, then cut it to maxBytes (UTF-8, never inside a
        // character). No value is ever partly read, so none can be partly shown. A binary body is not scanned, as without
        // maxBytes: its bytes are cut.
        const type = (headerList.find(([k]) => k === "content-type") || [])[1];
        if (textual(type)) {
          const redacted = redact(decodeBody(bytes, type));
          // stopAt is searched in the REDACTED text, so a marker made to match inside a sealed value matches nothing of it.
          const atMarker = stopAt !== null ? cutAtMarker(redacted, stopAt) : redacted;
          const cut = maxBytes !== null ? cutUtf8(atMarker, maxBytes) : atMarker;
          const cutHeaders = headerList.map(([k, v]) => (k === "content-type" ? [k, "text/plain; charset=utf-8"] : [k, v]));
          return response(status, current.toString(), cutHeaders, Buffer.from(cut, "utf8"), cut.length < redacted.length);
        }
        if (maxBytes !== null && bytes.length > maxBytes) { bytes = bytes.subarray(0, maxBytes); truncated = true; }
      }
      return response(status, current.toString(), headerList, bytes, cuts ? truncated : null);
    }
    throw kinoError("network", "too many redirects");
  }

  // --- crypto (node:crypto), same names, encodings and errors as the app ---
  const k = contract.crypto;
  const buf = (v, enc, field) => {
    if (typeof v !== "string") throw kinoError("crypto_error", `missing "${field}"`);
    if (!k.encodings.includes(enc)) throw kinoError("crypto_error", "unknown encoding: " + String(enc).slice(0, 20));
    if (enc === "hex" && (v.length % 2 !== 0 || /[^0-9a-f]/i.test(v))) throw kinoError("crypto_error", `"${field}" is not valid hex`);
    if (enc === "base64" && /[^A-Za-z0-9+/=_\-\s]/.test(v)) throw kinoError("crypto_error", `"${field}" is not valid base64`);
    const b = Buffer.from(v, enc === "utf8" ? "utf8" : enc === "hex" ? "hex" : "base64");
    if (b.length > k.maxDataBytes) throw kinoError("crypto_error", `"${field}" is over ${kb(k.maxDataBytes)}`);
    return b;
  };
  const out = (b, enc) => {
    if (!k.encodings.includes(enc)) throw kinoError("crypto_error", "unknown encoding: " + String(enc).slice(0, 20));
    return b.toString(enc === "utf8" ? "utf8" : enc);
  };
  // A marker in `data`, `iv` or `aad` is refused whatever the key is (spec §5): those are paths
  // that hand the value back or let it be computed (a sealed iv or aad falls to CBC-vs-ECB /
  // GHASH's E_K(0), even under a sealed key). Checked before anything else, exactly like the app.
  const sealedIn = (v) => typeof v === "string" && pluginSecrets && pluginSecrets.containsMarker(v);
  const refuseSealedDataLike = (p) => {
    if (sealedIn(p.data) || sealedIn(p.iv) || sealedIn(p.aad)) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
  };
  /** A key-like string (cipher key, hmac key, pbkdf2 password/salt) substituted if it holds a marker. */
  const openKeyLike = (v) => (sealedIn(v) ? pluginSecrets.substitute(v) : v);
  const redactOut = (v) => (pluginSecrets ? pluginSecrets.redact(v) : v);

  // Kino 0.9.95 "sha256-ctr", as PluginCrypto.kt: keystream block i = SHA-256(key || iv || counter(start + i)); encrypt and decrypt are one XOR.
  function sha256Ctr(decrypt, typedEnc, p) {
    if (p.aad != null) throw kinoError("crypto_error", "sha256-ctr does not accept aad");
    const key = buf(openKeyLike(p.key), typedEnc || p.keyEncoding || "utf8", "key");
    // An omitted or null iv is empty (the app's prelude drops null fields).
    const iv = p.iv == null ? Buffer.alloc(0) : buf(p.iv, p.ivEncoding || "utf8", "iv");
    const data = buf(p.data, p.inputEncoding || (decrypt ? "base64" : "utf8"), "data");
    if (key.length < 1 || key.length > 64) throw kinoError("crypto_error", `the sha256-ctr key must be 1 to 64 bytes, it is ${key.length}`);
    if (iv.length > 64) throw kinoError("crypto_error", `the sha256-ctr iv must be at most 64 bytes, it is ${iv.length}`);
    // An absent or null counter means the defaults; anything else must be an object, as in the app.
    if (p.counter != null && (typeof p.counter !== "object" || Array.isArray(p.counter))) throw kinoError("crypto_error", INVALID_CRYPTO);
    const c = p.counter ?? {};
    const width = c.bytes === undefined ? 4 : c.bytes, endian = c.endian === undefined ? "big" : c.endian;
    if (width !== 4 && width !== 8) throw kinoError("crypto_error", INVALID_CRYPTO);
    if (endian !== "big" && endian !== "little") throw kinoError("crypto_error", INVALID_CRYPTO);
    const start = c.start === undefined ? 0 : c.start;
    if (!Number.isSafeInteger(start) || start < 0 || (width === 4 && start > 0xFFFFFFFF)) throw kinoError("crypto_error", INVALID_CRYPTO);
    const blocks = Math.ceil(data.length / 32);
    // With start <= 2^53-1 an 8-byte counter cannot overflow, so only the 4-byte width is checked.
    if (width === 4 && blocks > 0 && start + blocks - 1 > 0xFFFFFFFF) throw kinoError("crypto_error", "sha256-ctr counter overflows its width");
    const res = Buffer.alloc(data.length), ctr = Buffer.alloc(width);
    for (let b = 0; b < blocks; b++) {
      const v = BigInt(start) + BigInt(b);
      width === 4 ? (endian === "big" ? ctr.writeUInt32BE(Number(v)) : ctr.writeUInt32LE(Number(v))) : (endian === "big" ? ctr.writeBigUInt64BE(v) : ctr.writeBigUInt64LE(v));
      const ks = createHash("sha256").update(key).update(iv).update(ctr).digest();
      for (let i = b * 32, j = 0; i < data.length && j < 32; i++, j++) res[i] = data[i] ^ ks[j];
    }
    return redactOut(out(res, p.outputEncoding || (decrypt ? "utf8" : "base64")));
  }
  function cipher(decrypt, alg, p = {}) {
    let typedEnc = null;
    if (pluginSecrets) {
      refuseSealedDataLike(p);
      // A typed cipher key (apiVersion 6) as the WHOLE key: read with the manifest's encoding, so it
      // is safe for des-ede3 too; the JS-chosen keyEncoding is ignored.
      typedEnc = typeof p.key === "string" ? pluginSecrets.cipherKeyEncoding(p.key) : null;
      // A cipher key must be EXACTLY one marker, nothing before or after it: the rest of a longer
      // key would be known, and peeling it off shrinks the search to the secret alone.
      if (sealedIn(p.key) && !pluginSecrets.isMarker(p.key)) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
      // An untyped one only as an AES key: a des-ede3 key read under a JS-chosen keyEncoding can
      // carry little entropy per byte, which puts it in reach of a search.
      if (sealedIn(p.key) && typedEnc === null && !String(alg).startsWith("aes-")) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
    }
    if (!k.ciphers.includes(alg)) throw kinoError("crypto_error", "unknown cipher: " + String(alg).slice(0, 20));
    if (alg === "sha256-ctr") return sha256Ctr(decrypt, typedEnc, p);
    const key = buf(openKeyLike(p.key), typedEnc || p.keyEncoding || "utf8", "key");
    const data = buf(p.data, p.inputEncoding || (decrypt ? "base64" : "utf8"), "data");
    const bits = alg.startsWith("des") ? 192 : Number(alg.split("-")[1]);
    if (key.length * 8 !== bits) throw kinoError("crypto_error", `the ${alg} key must be ${bits / 8} bytes, it is ${key.length}`);
    const mode = alg.split("-")[2];
    const iv = mode === "ecb" ? null : buf(p.iv, p.ivEncoding || "utf8", "iv");
    const padding = p.padding === undefined ? "pkcs7" : p.padding;
    if (padding !== "pkcs7" && padding !== "none") throw kinoError("crypto_error", "unknown padding: " + String(padding).slice(0, 20));
    try {
      let result;
      if (mode === "gcm") {
        const c = decrypt ? createDecipheriv(alg, key, iv) : createCipheriv(alg, key, iv);
        if (p.aad !== undefined) c.setAAD(buf(p.aad, p.aadEncoding || "utf8", "aad"));
        if (decrypt) {
          if (data.length < 16) throw kinoError("crypto_error", "the ciphertext is missing its 16-byte tag");
          c.setAuthTag(data.subarray(data.length - 16));
          result = out(Buffer.concat([c.update(data.subarray(0, data.length - 16)), c.final()]), p.outputEncoding || "utf8");
        } else {
          result = out(Buffer.concat([c.update(data), c.final(), c.getAuthTag()]), p.outputEncoding || "base64");
        }
      } else {
        const c = decrypt ? createDecipheriv(alg, key, iv) : createCipheriv(alg, key, iv);
        if (mode !== "ctr") c.setAutoPadding(padding === "pkcs7");
        result = out(Buffer.concat([c.update(data), c.final()]), p.outputEncoding || (decrypt ? "utf8" : "base64"));
      }
      return redactOut(result);
    } catch (e) {
      if (e.code && String(e.code).startsWith("KinoError")) throw e;
      if (e.name && e.name.startsWith("KinoError")) throw e;
      throw kinoError("crypto_error", decrypt ? "couldn't decrypt: wrong key or iv" : "invalid crypto operation");
    }
  }
  // --- kino.crypto byte ops (apiVersion 13), as PluginCrypto.kt: AES-256-IGE, big-integer modPow over hex, gunzip. A sealed
  // value is refused in every field, whatever the op (an IGE call under a sealed key would be a decryption oracle). ---
  const BYTES = k.bytesOps;
  const INVALID_CRYPTO = "invalid crypto operation";
  const refuseSealedAny = (...vs) => {
    if (pluginSecrets && vs.some((v) => typeof v === "string" && (pluginSecrets.containsMarker(v) || pluginSecrets.containsCipherKeyMarker(v)))) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
  };
  function aesIge(dir, key, iv, data, p = {}) {
    refuseSealedAny(dir, key, iv, data);
    if (dir !== "encrypt" && dir !== "decrypt") throw kinoError("crypto_error", INVALID_CRYPTO);
    return redactOut(out(igeBytes(dir === "encrypt", key, iv, data, p), p.outputEncoding || "base64"));
  }
  function igeBytes(encrypt, key, iv, data, p) {
    const keyB = buf(key, p.keyEncoding || "utf8", "key"), ivB = buf(iv, p.ivEncoding || "utf8", "iv"), dataB = buf(data, p.inputEncoding || "utf8", "data");
    if (keyB.length !== 32 || ivB.length !== 32 || dataB.length % 16 !== 0) throw kinoError("crypto_error", INVALID_CRYPTO);
    const c = encrypt ? createCipheriv("aes-256-ecb", keyB, null) : createDecipheriv("aes-256-ecb", keyB, null);
    c.setAutoPadding(false);
    let y = Buffer.from(ivB.subarray(0, 16)), x = Buffer.from(ivB.subarray(16, 32));
    const res = Buffer.alloc(dataB.length);
    const tmp = Buffer.alloc(16);
    for (let i = 0; i < dataB.length; i += 16) {
      const block = dataB.subarray(i, i + 16);
      for (let j = 0; j < 16; j++) tmp[j] = block[j] ^ (encrypt ? y[j] : x[j]);
      const e = c.update(tmp);
      for (let j = 0; j < 16; j++) res[i + j] = e[j] ^ (encrypt ? x[j] : y[j]);
      if (encrypt) { x = Buffer.from(block); y = Buffer.from(res.subarray(i, i + 16)); } else { x = Buffer.from(res.subarray(i, i + 16)); y = Buffer.from(block); }
    }
    return res;
  }
  const bigHex = (v, field) => {
    if (typeof v !== "string") throw kinoError("crypto_error", `missing "${field}"`);
    const t = v.replace(/^0+/, "");
    if (/[^0-9a-f]/i.test(t)) throw kinoError("crypto_error", `"${field}" is not valid hex`);
    if (t.length > BYTES.modPowMaxBits / 4) throw kinoError("crypto_error", field === "mod" ? `the modulus is over ${BYTES.modPowMaxBits} bits` : `"${field}" is over ${BYTES.modPowMaxBits} bits`);
    if (v === "") throw kinoError("crypto_error", INVALID_CRYPTO);
    return t === "" ? 0n : BigInt("0x" + t);
  };
  function modPow(base, exp, mod) {
    refuseSealedAny(base, exp, mod);
    const b = bigHex(base, "base"), e = bigHex(exp, "exp"), m = bigHex(mod, "mod");
    if (m === 0n) throw kinoError("crypto_error", INVALID_CRYPTO);
    let result = 1n % m, sq = b % m, ex = e;
    while (ex > 0n) { if (ex & 1n) result = (result * sq) % m; sq = (sq * sq) % m; ex >>= 1n; }
    return redactOut(result.toString(16).padStart((m.toString(16).length + 1 >> 1) * 2, "0"));
  }
  function gunzip(data, p = {}) {
    refuseSealedAny(data);
    const input = buf(data, p.inputEncoding || "base64", "data");
    let raw;
    try {
      raw = gunzipSync(input, { maxOutputLength: k.maxGunzipBytes });
    } catch (e) {
      if (e && e.code === "ERR_BUFFER_TOO_LARGE") throw kinoError("crypto_error", `the unzipped data is over ${kb(k.maxGunzipBytes)}`);
      throw kinoError("crypto_error", INVALID_CRYPTO);
    }
    return redactOut(out(raw, p.outputEncoding || "utf8"));
  }
  // Kino 0.9.95: data XORed with the key repeated over its length.
  function xor(data, key, p = {}) {
    refuseSealedAny(data, key);
    const keyB = buf(key, p.keyEncoding || "utf8", "key"), dataB = buf(data, p.inputEncoding || "utf8", "data");
    if (keyB.length === 0) throw kinoError("crypto_error", "xor needs a non-empty key");
    if (dataB.length === 0) throw kinoError("crypto_error", "xor needs non-empty data");
    const res = Buffer.alloc(dataB.length);
    for (let i = 0; i < res.length; i++) res[i] = dataB[i] ^ keyB[i % keyB.length];
    return redactOut(out(res, p.outputEncoding || "base64"));
  }
  function convert(data, from, to) {
    refuseSealedAny(data, from, to);
    if (!k.encodings.includes(from)) throw kinoError("crypto_error", "unknown encoding: " + String(from ?? "").slice(0, 20));
    if (!k.encodings.includes(to)) throw kinoError("crypto_error", "unknown encoding: " + String(to ?? "").slice(0, 20));
    return redactOut(out(buf(data, from, "data"), to));
  }
  // AES-256-IGE decryption checked by SHA-256(macPrefix || plaintext)[macOffset, macOffset + mac.length) === mac, as PluginCrypto.kt.
  function aesIgeVerify(key, iv, data, p = {}) {
    refuseSealedAny(key, iv, data, p.mac, p.macPrefix);
    const macEnc = p.macEncoding || "hex";
    const mac = buf(p.mac, macEnc, "mac");
    const prefix = p.macPrefix === undefined || p.macPrefix === null ? Buffer.alloc(0) : buf(p.macPrefix, macEnc, "macPrefix");
    const offset = p.macOffset === undefined || p.macOffset === null ? 0 : p.macOffset;
    if (!Number.isInteger(offset) || offset < 0 || offset > 31 || mac.length === 0 || offset + mac.length > 32) throw kinoError("crypto_error", INVALID_CRYPTO);
    const plain = igeBytes(false, key, iv, data, p);
    const digest = createHash("sha256").update(prefix).update(plain).digest();
    if (!timingSafeEqual(digest.subarray(offset, offset + mac.length), mac)) throw kinoError("crypto_error", "the mac doesn't match");
    return redactOut(out(plain, p.outputEncoding || "base64"));
  }
  const crypto = Object.freeze({
    hash(alg, data, p = {}) {
      if (sealedIn(String(data))) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
      if (!k.hashes.includes(alg)) throw kinoError("crypto_error", "unknown hash algorithm: " + String(alg).slice(0, 20));
      return redactOut(out(createHash(alg).update(buf(String(data), p.inputEncoding || "utf8", "data")).digest(), p.outputEncoding || "hex"));
    },
    hmac(alg, key, data, p = {}) {
      if (sealedIn(String(data))) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
      if (pluginSecrets && pluginSecrets.containsCipherKeyMarker(String(key))) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
      if (!k.hashes.includes(alg)) throw kinoError("crypto_error", "unknown hmac algorithm: " + String(alg).slice(0, 20));
      // Unlike a cipher key, the hmac key may join a marker with other text (e.g. OAuth 1's
      // `consumerSecret&tokenSecret`): HMAC mixes its whole key through a hash, so a known part
      // never splits the unknown one off.
      const keyBuf = buf(openKeyLike(String(key)), p.keyEncoding || "utf8", "key");
      if (!keyBuf.length) throw kinoError("crypto_error", "the hmac key is empty");
      return redactOut(out(createHmac(alg, keyBuf).update(buf(String(data), p.inputEncoding || "utf8", "data")).digest(), p.outputEncoding || "hex"));
    },
    encrypt: (alg, p) => cipher(false, alg, p),
    decrypt: (alg, p) => cipher(true, alg, p),
    pbkdf2(hash, password, salt, iterations, keyLength, p = {}) {
      if (pluginSecrets && (pluginSecrets.containsCipherKeyMarker(String(password)) || pluginSecrets.containsCipherKeyMarker(String(salt)))) throw kinoError("crypto_error", SEALED_CRYPTO_REFUSED);
      if (!k.pbkdf2Hashes.includes(hash)) throw kinoError("crypto_error", "unknown pbkdf2 hash: " + String(hash).slice(0, 20));
      if (!Number.isInteger(iterations) || iterations < 1 || iterations > k.pbkdf2MaxIterations) throw kinoError("crypto_error", `pbkdf2 iterations between 1 and ${k.pbkdf2MaxIterations}`);
      if (!Number.isInteger(keyLength) || keyLength < 1 || keyLength > k.pbkdf2MaxKeyBytes) throw kinoError("crypto_error", `pbkdf2 key length between 1 and ${k.pbkdf2MaxKeyBytes} bytes`);
      // password and salt may both join a marker with other text, same reasoning as the hmac key.
      const password0 = openKeyLike(String(password)), salt0 = openKeyLike(String(salt));
      return redactOut(out(pbkdf2Sync(buf(password0, p.keyEncoding || "utf8", "password"), buf(salt0, p.inputEncoding || "utf8", "salt"), iterations, keyLength, hash), p.outputEncoding || "hex"));
    },
    randomBytes(n, enc = "hex") {
      if (!Number.isInteger(n) || n < 1 || n > k.randomMaxBytes) throw kinoError("crypto_error", `randomBytes takes 1 to ${k.randomMaxBytes} bytes`);
      return redactOut(out(randomBytes(n), enc));
    },
    uuid: () => redactOut(randomUUID()),
    ...(contract.apiVersion >= BYTES.apiVersion ? { aesIge, modPow, gunzip, convert, aesIgeVerify, xor } : {}),
    // apiVersion 6's key pairs: the kit reports apiVersion contract.apiVersion, so they are here whenever the app's are.
    ...(contract.apiVersion >= KP.apiVersion ? keyPairApi({ pluginSecrets, buf }) : {}),
  });

  // --- kino.nuvio (Kino 0.9.71, apiVersion 11, capability "nuvio"): the app installs and asks the scrapers of the Nuvio
  // repositories the manifest names (nuvioRepos). The kit has no scrapers: it answers from a fixture (KINO_NUVIO_FIXTURE),
  // with the app's checks, limits and codes, so the plugin's own logic -- which scrapers, in what order, how the copies
  // merge -- runs offline. ---
  const N = contract.kinoNuvio;
  const nuvioBucket = tokenBucket(N.perMinute, 60_000, now);
  const nuvioFixtureFile = nuvioFixture === undefined ? env.KINO_NUVIO_FIXTURE : nuvioFixture;
  const nuvioRepoAnswers = typeof nuvioFixtureFile === "string" && nuvioFixtureFile ? readJsonFile(nuvioFixtureFile, "KINO_NUVIO_FIXTURE") : plainObject(nuvioFixtureFile) ? nuvioFixtureFile : null;
  const nuvioInstalled = new Map(); // repository -> Map(scraper id -> { id, name }) in install order
  const repoKey = (r) => String(r).trim().toLowerCase();
  const nuvioScraperList = (q) => {
    if (q.scrapers === undefined) return undefined;
    if (!Array.isArray(q.scrapers) || q.scrapers.length > N.maxScraperFilter || !q.scrapers.every((s) => typeof s === "string" && s)) {
      throw kinoError("invalid_request", `kino.nuvio: "scrapers" is a list of at most ${N.maxScraperFilter} scraper ids`);
    }
    return q.scrapers;
  };
  async function nuvioRepo(query) {
    await null;
    if (!plainObject(query) || typeof query.repo !== "string" || !query.repo.trim()) throw kinoError("invalid_request", 'kino.nuvio: the query needs a "repo" (owner/repo or the https address of a Nuvio manifest)');
    if (JSON.stringify(query).length > N.maxRequestChars) throw kinoError("invalid_request", `kino.nuvio: the query is longer than ${N.maxRequestChars} characters`);
    const declared = Array.isArray(manifest.nuvioRepos) ? manifest.nuvioRepos.map(repoKey) : [];
    if (!manifest.capabilities.includes(N.capability) || !declared.includes(repoKey(query.repo))) {
      throw kinoError("not_allowed", `kino.nuvio: this plugin does not declare the "${N.capability}" capability with "${query.repo.slice(0, 80)}" in "${N.manifestField}"`);
    }
    if (!nuvioBucket.take()) throw kinoError("rate_limited", `too many kino.nuvio calls in a minute (at most ${N.perMinute}); wait a moment`);
    const key = Object.keys(nuvioRepoAnswers || {}).find((k) => repoKey(k) === repoKey(query.repo));
    if (!key) throw kinoError("unavailable", `the Node kit has no Nuvio repository to read: give it a fixture with KINO_NUVIO_FIXTURE (a repository "${query.repo.slice(0, 80)}" with its scrapers and their answers); the real scrapers only run in the app`);
    const repo = nuvioRepoAnswers[key];
    const offered = (Array.isArray(repo.available) ? repo.available : []).filter((o) => plainObject(o) && typeof o.id === "string" && o.id).slice(0, N.maxOffered);
    if (!nuvioInstalled.has(repoKey(query.repo))) nuvioInstalled.set(repoKey(query.repo), new Map());
    const isRemoved = (id) => repo.removed === true || offered.some((o) => o.id === id && o.removed === true);
    return { repo, offered, installed: nuvioInstalled.get(repoKey(query.repo)), isRemoved };
  }
  const nuvioApi = Object.freeze({
    async available(query) {
      const { offered, installed, isRemoved } = await nuvioRepo(query);
      return offered.map((o) => ({
        id: o.id, name: String(o.name || o.id), description: String(o.description || "").slice(0, 120),
        types: Array.isArray(o.types) ? o.types.map(String) : [], languages: Array.isArray(o.languages) ? o.languages.map(String) : [],
        compatible: o.compatible !== false, installed: installed.has(o.id),
        ...(!installed.has(o.id) && isRemoved(o.id) ? { removed: true } : {}),
      }));
    },
    async use(query) {
      const { offered, installed, isRemoved } = await nuvioRepo(query);
      if (!Array.isArray(query.scrapers) || !query.scrapers.length || query.scrapers.length > N.maxUse || !query.scrapers.every((s) => typeof s === "string" && s)) {
        throw kinoError("invalid_request", `kino.nuvio.use needs "scrapers": 1 to ${N.maxUse} scraper ids`);
      }
      const ready = [];
      const failed = [];
      for (const id of query.scrapers) {
        const o = offered.find((x) => x.id === id);
        if (installed.has(id)) ready.push(id);
        else if (isRemoved(id)) failed.push({ id, code: N.removedCode, message: "the person removed this scraper" });
        else if (!o) failed.push({ id, code: "not_found", message: "the repository offers no such scraper" });
        else if (o.compatible === false) failed.push({ id, code: "refused", message: "Kino does not use this scraper (it needs torrents)" });
        else { if (!installed.has(id)) installed.set(id, { id, name: String(o.name || id) }); ready.push(id); }
      }
      return { ready, failed };
    },
    async scrapers(query) {
      const { installed } = await nuvioRepo(query);
      const only = nuvioScraperList(query);
      return [...installed.values()].filter((s) => !only || only.includes(s.id)).map((s) => ({ id: s.id, name: s.name }));
    },
    async streams(query) {
      const { repo, installed } = await nuvioRepo(query);
      const only = nuvioScraperList(query);
      if (!["movie", "series", "tv"].includes(query.type)) throw kinoError("invalid_request", 'kino.nuvio.streams: "type" is "movie", "series" or "tv"');
      if (!Number.isInteger(query.tmdbId) || query.tmdbId < 1) throw kinoError("invalid_request", 'kino.nuvio.streams: "tmdbId" is the title\'s TMDB id (a positive integer)');
      const isSeries = query.type !== "movie";
      if (isSeries && (!Number.isInteger(query.season) || query.season < 0 || !Number.isInteger(query.episode) || query.episode < 1)) {
        throw kinoError("invalid_request", 'kino.nuvio.streams: a series needs "season" and "episode"');
      }
      const timeoutMs = query.timeoutMs === undefined ? N.scraperTimeoutMs : query.timeoutMs;
      if (!Number.isInteger(timeoutMs) || timeoutMs < N.minScraperTimeoutMs || timeoutMs > N.scraperTimeoutMs) {
        throw kinoError("invalid_request", `kino.nuvio.streams: "timeoutMs" is ${N.minScraperTimeoutMs} to ${N.scraperTimeoutMs}`);
      }
      const asked = [...installed.values()].filter((s) => !only || only.includes(s.id));
      const keys = isSeries ? [`series:${query.tmdbId}:${query.season}:${query.episode}`, `series:${query.tmdbId}`] : [`movie:${query.tmdbId}`];
      const results = asked.slice(0, N.maxScrapers).map((s) => {
        const scraper = { id: s.id, name: s.name };
        const answers = plainObject(repo.streams) && plainObject(repo.streams[s.id]) ? repo.streams[s.id] : {};
        const hitKey = keys.find((k) => Object.prototype.hasOwnProperty.call(answers, k));
        const hit = hitKey === undefined ? undefined : answers[hitKey];
        if (!plainObject(hit)) return { scraper, ok: false, code: "not_found", message: "this scraper has no stream for the title" };
        if (hit.delayMs > timeoutMs) return { scraper, ok: false, code: "timeout", message: `this scraper took longer than ${timeoutMs} ms` };
        if (plainObject(hit.error)) return { scraper, ok: false, code: String(hit.error.code || "failed"), message: String(hit.error.message || "the scraper failed") };
        if (typeof hit.url !== "string" || !hit.url) return { scraper, ok: false, code: "failed", message: "the scraper answered no address" };
        const { delayMs, error, ...stream } = hit;
        return { scraper, ok: true, stream };
      });
      return { results, truncated: asked.length > N.maxScrapers };
    },
  });

  // --- kino.meta (Kino 0.9.53): the app asks TMDB, AniList and the person's other meta plugins; the kit answers from a
  // fixture, else null. Same checks, same rate limit, same codes. ---
  const M = contract.kinoMeta;
  const metaBucket = tokenBucket(M.perMinute, 60_000, now);
  const metaFixtureFile = metaFixture === undefined ? env.KINO_META_FIXTURE : metaFixture;
  const metaAnswers = typeof metaFixtureFile === "string" && metaFixtureFile ? readJsonFile(metaFixtureFile, "KINO_META_FIXTURE") : plainObject(metaFixtureFile) ? metaFixtureFile : null;
  async function meta(query) {
    await null;
    const q = kinoMetaRequest(query, manifest.apiVersion);
    if (!metaBucket.take()) throw kinoError("rate_limited", `too many kino.meta calls in a minute (at most ${M.perMinute}); wait a moment`);
    if (!metaAnswers) return null;
    // Kino 0.9.55's lookup by title: the fixture's "<type>:title:<normalised title>:<year>", then without the year.
    if (q.title) {
      const t = normaliseMetaTitle(q.title);
      const hit = (q.year ? metaAnswers[`${q.type}:title:${t}:${q.year}`] : undefined) ?? metaAnswers[`${q.type}:title:${t}`];
      return hit === undefined || hit === null ? null : JSON.parse(JSON.stringify(hit));
    }
    for (const key of M.idKeys) {
      if (q.ids[key] === undefined) continue;
      const hit = metaAnswers[`${q.type}:${key}:${q.ids[key]}`] ?? metaAnswers[`${key}:${q.ids[key]}`];
      if (hit !== undefined) return hit === null ? null : JSON.parse(JSON.stringify(hit));
    }
    return null;
  }

  // --- kino.tmdb (Kino 0.9.53): the app asks TMDB on Kino's own key first (its limits: kinoKeyPerWindow per plugin,
  // kinoKeyGlobalPerWindow for all) and on the person's key only when Kino's fails. The kit has neither: your key ([tmdbKey],
  // KINO_TMDB_KEY or sdk/config.json's tmdbKey) stands in for Kino's, under Kino's stricter limit, with no person's key to
  // fall back to; a fixture stands in for TMDB (and a key). ---
  const T = contract.kinoTmdb;
  const tmdbBucket = tokenBucket(T.perWindow, T.windowMs, now);
  const kinoKeyBucket = tokenBucket(T.kinoKeyPerWindow, T.windowMs, now);
  const personKey = tmdbKey === undefined ? kitTmdbKey(undefined, env) : tmdbKey;
  const tmdbFixtureFile = tmdbFixture === undefined ? env.KINO_TMDB_FIXTURE : tmdbFixture;
  const tmdbAnswers = typeof tmdbFixtureFile === "string" && tmdbFixtureFile ? readJsonFile(tmdbFixtureFile, "KINO_TMDB_FIXTURE") : plainObject(tmdbFixtureFile) ? tmdbFixtureFile : null;
  const tmdbCache = new Map();
  // Every text that could reach the plugin or the console loses the key first.
  const scrubKey = (text) => (personKey ? String(text).split(personKey).join("***") : String(text));
  async function tmdb(path, params) {
    await null;
    const { path: p, query } = kinoTmdbRequest(path, params);
    if (!tmdbBucket.take()) throw kinoError("rate_limited", `too many kino.tmdb calls (at most ${T.perWindow} every ${T.windowMs / 1000} s); wait a moment`);
    const cacheKey = query ? `${p}?${query}` : p;
    if (tmdbAnswers) {
      const hit = Object.prototype.hasOwnProperty.call(tmdbAnswers, cacheKey) ? tmdbAnswers[cacheKey] : Object.prototype.hasOwnProperty.call(tmdbAnswers, p) ? tmdbAnswers[p] : undefined;
      if (hit === undefined) throw kinoError("not_found", "KINO_TMDB_FIXTURE doesn't have " + cacheKey.slice(0, 200));
      return JSON.parse(JSON.stringify(hit));
    }
    const v3 = personKey && new RegExp(T.keyPatterns.v3).test(personKey);
    const v4 = personKey && !v3 && new RegExp(T.keyPatterns.v4).test(personKey);
    if (!v3 && !v4) throw noTmdbKeyError(lang);
    const cached = tmdbCache.get(cacheKey);
    if (cached && now() - cached.at < T.cacheTtlMs) return JSON.parse(cached.text);
    if (!kinoKeyBucket.take()) throw kinoError("rate_limited", `too many kino.tmdb calls on Kino's key (at most ${T.kinoKeyPerWindow} every ${T.windowMs / 1000} s); in Kino the person's key, if any, would answer`);
    const qs = [query, v3 ? "api_key=" + encodeURIComponent(personKey) : ""].filter(Boolean).join("&");
    const url = T.base + p + (qs ? "?" + qs : "");
    const headers = { Accept: "application/json", "User-Agent": `Kino/${appVersion}` };
    if (v4) headers.Authorization = "Bearer " + personKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), T.timeoutMs);
    let r, bytes;
    try {
      r = await fetchImpl(url, { method: "GET", headers, redirect: "manual", signal: controller.signal });
      bytes = Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (controller.signal.aborted) throw kinoError("timeout", "TMDB took too long");
      throw kinoError("network", "couldn't connect to TMDB: " + scrubKey(e && e.message).slice(0, 150));
    } finally {
      clearTimeout(timer);
    }
    if (bytes.length > T.maxBodyBytes) throw kinoError("too_large", `the TMDB answer is over ${kb(T.maxBodyBytes)}`);
    // In Kino a refused or rate-limited Kino key goes again on the person's key; the kit has none to try.
    if (r.status === 401 || r.status === 403) throw kinoError("unavailable", `TMDB refused the key (${r.status}): check KINO_TMDB_KEY`);
    if (r.status === 404) throw kinoError("not_found", "TMDB doesn't have " + p.slice(0, 200));
    if (r.status === 429) throw kinoError("rate_limited", "TMDB asked to wait (429)");
    if (r.status < 200 || r.status > 299) throw kinoError("unavailable", "TMDB answered " + r.status);
    const text = bytes.toString("utf8");
    let body;
    try { body = JSON.parse(text); } catch { throw kinoError("unavailable", "TMDB answered something that isn't JSON"); }
    if (text.length <= T.maxCachedBodyChars) {
      tmdbCache.delete(cacheKey);
      tmdbCache.set(cacheKey, { at: now(), text });
      while (tmdbCache.size > T.maxCachedEntries) tmdbCache.delete(tmdbCache.keys().next().value);
    }
    return body;
  }

  // --- kino.image.thumbnail (Kino 0.9.84): the app downloads under the plugin's own fetch rules and re-encodes a small JPEG
  // natively. Node has no image codec, so the kit downloads the same way (kino.fetch: hosts, https, budget) and answers the
  // bytes as a data: address ONLY when they already are a JPEG or PNG within maxWidth and maxBytes; anything else is
  // `kit_unsupported` (the app does it). KINO_THUMBNAIL_FIXTURE=<file> (or the thumbnailFixture option) answers that file. ---
  const IM = contract.kinoImage;
  const imageBucket = tokenBucket(IM.perMinute, 60_000, now);
  const thumbnailFixtureFile = thumbnailFixture === undefined ? env.KINO_THUMBNAIL_FIXTURE : thumbnailFixture;
  const unsupported = (why) => {
    writeErr(`kino.image.thumbnail: the kit can't make a thumbnail (${why}); in the Kino app it works for any JPEG, PNG, WebP or GIF. Use KINO_THUMBNAIL_FIXTURE=<file> to try your plugin offline.`);
    return kinoError("kit_unsupported", `the kit has no image codec (${why}); in the Kino app this works`);
  };
  async function imageThumbnail(url, options) {
    await null;
    const req = kinoImageRequest(url, options);
    if (!imageBucket.take()) throw kinoError("rate_limited", `too many kino.image calls (at most ${IM.perMinute} a minute); wait a moment`);
    if (typeof thumbnailFixtureFile === "string" && thumbnailFixtureFile) {
      if (!existsSync(thumbnailFixtureFile)) throw kinoError("not_found", "KINO_THUMBNAIL_FIXTURE doesn't exist: " + thumbnailFixtureFile.slice(0, 200));
      return IM.output + readFileSync(thumbnailFixtureFile).toString("base64");
    }
    let r;
    try {
      r = await fetchGated(req.url, { method: "GET" });
    } catch (e) {
      // The plugin's own fetch rules decide: its codes pass through (host_not_allowed, timeout, network, too_large, rate_limited).
      const c = e && e.code;
      throw kinoError(c === "invalid_request" ? "bad_request" : IM.errorCodes.includes(c) ? c : "network", e && e.message);
    }
    if (!r.ok) throw kinoError(r.status === 404 || r.status === 410 ? "not_found" : "network", `the picture's server answered ${r.status}`);
    if (r.truncated) throw kinoError("too_large", "the picture is over " + kb(IM.maxDownloadBytes));
    const bytes = Buffer.from(r.base64(), "base64");
    if (bytes.length > IM.maxDownloadBytes) throw kinoError("too_large", "the picture is over " + kb(IM.maxDownloadBytes));
    const info = kitImageSize(bytes);
    if (!info) {
      const gif = bytes.length > 4 && bytes.subarray(0, 4).toString("latin1") === "GIF8";
      const webp = bytes.length > 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
      if (gif || webp) throw unsupported(gif ? "a GIF needs re-encoding" : "a WebP needs re-encoding");
      throw kinoError("not_image", "that address is not a JPEG, PNG, WebP or GIF picture");
    }
    if (info.w > req.maxWidth) throw unsupported(`the picture is ${info.w} px wide, over maxWidth ${req.maxWidth}`);
    if (bytes.length > req.maxBytes) throw unsupported(`the picture is ${bytes.length} bytes, over maxBytes ${req.maxBytes}`);
    // The app always answers a JPEG; the kit can only hand a PNG back as the PNG it is.
    return (info.type === "png" ? "data:image/png;base64," : IM.output) + bytes.toString("base64");
  }

  // --- kino.library (apiVersion 14, capability "library"): the app reads the active profile's history and favorites; the kit
  // answers from a fixture with the app's rules (PluginLibraryBridge), so a plugin sees the same refusals and the same shape.
  const LB = contract.kinoLibrary;
  const libraryBucket = tokenBucket(LB.perMinute, 60_000, now);
  const libraryFixtureFile = libraryFixture === undefined ? env.KINO_LIBRARY_FIXTURE : libraryFixture;
  const libraryData = typeof libraryFixtureFile === "string" && libraryFixtureFile ? readJsonFile(libraryFixtureFile, "KINO_LIBRARY_FIXTURE") : plainObject(libraryFixtureFile) ? libraryFixtureFile : {};
  const libraryOff = libraryRevoked || env.KINO_LIBRARY_REVOKED === "1";
  const dayOf = (ms) => ms - (((ms % LB.dayMs) + LB.dayMs) % LB.dayMs);
  const libraryEntry = (e, watched) => {
    const out = { title: String(e.title).slice(0, LB.maxTitleChars) };
    if (Number.isInteger(e.year)) out.year = e.year;
    out.kind = e.kind;
    out.ids = {};
    if (plainObject(e.ids)) {
      if (Number.isInteger(e.ids.tmdb) && e.ids.tmdb > 0) out.ids.tmdb = e.ids.tmdb;
      if (typeof e.ids.imdb === "string" && /^tt\d{5,10}$/.test(e.ids.imdb)) out.ids.imdb = e.ids.imdb;
    }
    if (watched) {
      const p = Math.min(1, Math.max(0, typeof e.progress === "number" && Number.isFinite(e.progress) ? e.progress : 0));
      out.progress = Math.round(p / LB.progressStep) / Math.round(1 / LB.progressStep);
      out.watchedAtMs = dayOf(e.watchedAtMs);
      // A series' latest chapter played (PluginLibrary.watchedFrom), each only when the fixture numbers it; never a movie's.
      if (e.kind === "series" && Number.isInteger(e.season) && e.season >= 0) out.season = e.season;
      if (e.kind === "series" && Number.isInteger(e.episode) && e.episode >= 1) out.episode = e.episode;
    }
    return out;
  };
  // The approval and the call rules every kino.library function shares (PluginLibraryBridge.answer).
  function libraryGate() {
    if (!(manifest.capabilities || []).includes(LB.capability) || libraryOff) {
      throw kinoError("permission_denied", 'kino.library needs the "library" capability, approved by the person');
    }
    // Task 8q: a job's own run (run.mjs ... job) reads it too, with the same approval (PluginLibrary.FROM_JOB, "job" in
    // contract.kinoLibrary.fromFunctions); the app's message names only the person's own exports.
    if (syncCall || (callFunction !== null && !LB.fromFunctions.includes(callFunction))) {
      throw kinoError("permission_denied", `kino.library only answers while the person uses the plugin (${LB.fromFunctions.filter((f) => f !== contract.kinoJobs.export).join(", ")})`);
    }
  }
  // kino.library.stats (apiVersion 17, "Tu mes en Kino", contract.kinoLibrary.stats): the fixture's `stats` is { "yyyy-mm": month }; a
  // month it lacks is an empty one. The kit applies the app's shape: only the contract's fields, top sorted and capped, no 18+.
  const SB = LB.stats;
  const intOr0 = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  const monthStats = (month, e) => {
    const src = plainObject(e) ? e : {};
    const byKind = plainObject(src.secondsByKind) ? src.secondsByKind : {};
    const byBand = plainObject(src.secondsByBand) ? src.secondsByBand : null;
    const top = (Array.isArray(src.top) ? src.top : [])
      .filter((t) => plainObject(t) && t.adult !== true && typeof t.title === "string" && SB.kinds.includes(t.kind) && t.kind !== "live")
      .sort((a, b) => intOr0(b.seconds) - intOr0(a.seconds))
      .slice(0, SB.topMax)
      .map((t) => {
        const out = { title: t.title.slice(0, LB.maxTitleChars) };
        if (Number.isInteger(t.year)) out.year = t.year;
        out.kind = t.kind;
        out.ids = {};
        if (plainObject(t.ids)) {
          if (Number.isInteger(t.ids.tmdb) && t.ids.tmdb > 0) out.ids.tmdb = t.ids.tmdb;
          if (typeof t.ids.imdb === "string" && /^tt\d{5,10}$/.test(t.ids.imdb)) out.ids.imdb = t.ids.imdb;
        }
        if (typeof t.poster === "string" && t.poster !== "") out.poster = t.poster;
        if (Array.isArray(t.genres) && t.genres.length > 0) out.genres = t.genres.filter((g) => typeof g === "string");
        out.seconds = intOr0(t.seconds);
        return out;
      });
    return {
      month, estimated: src.estimated === true, seconds: intOr0(src.seconds),
      secondsByKind: Object.fromEntries(SB.kinds.map((k) => [k, intOr0(byKind[k])])),
      secondsByBand: byBand ? Object.fromEntries(SB.bands.map((b) => [b, intOr0(byBand[b])])) : null,
      titles: intOr0(src.titles), episodes: intOr0(src.episodes), activeDays: intOr0(src.activeDays), longestStreakDays: intOr0(src.longestStreakDays), top,
    };
  };
  async function libraryStatsCall(options) {
    await null;
    libraryGate();
    const bad = () => kinoError("bad_request", SB.badRequestMessage);
    if (options !== undefined && options !== null && !plainObject(options)) throw bad();
    const o = options || {};
    if (Object.keys(o).some((k) => k !== "month" && o[k] !== undefined)) throw bad();
    if (o.month !== undefined && o.month !== null && !(typeof o.month === "string" && new RegExp(SB.monthPattern).test(o.month))) throw bad();
    if (!libraryBucket.take()) throw kinoError("rate_limited", `too many kino.library calls (at most ${LB.perMinute} a minute)`);
    const month = o.month ?? new Date(now()).toISOString().slice(0, 7);
    const all = plainObject(libraryData.stats) ? libraryData.stats : {};
    return monthStats(month, all[month]);
  }
  async function libraryCall(op, options) {
    await null;
    libraryGate();
    const bad = () => kinoError("bad_request", "kino.library: limit is a whole number from 1, kind is \"movie\" or \"series\", sinceMs (watched only) a whole number from 0");
    if (options !== undefined && options !== null && !plainObject(options)) throw bad();
    const o = options || {};
    if (o.limit !== undefined && o.limit !== null && !(Number.isInteger(o.limit) && o.limit >= 1)) throw bad();
    if (o.kind !== undefined && o.kind !== null && !LB.kinds.includes(o.kind)) throw bad();
    if (o.sinceMs !== undefined && o.sinceMs !== null && (op !== "watched" || !(Number.isInteger(o.sinceMs) && o.sinceMs >= 0))) throw bad();
    if (o.month !== undefined) throw bad();
    if (!libraryBucket.take()) throw kinoError("rate_limited", `too many kino.library calls (at most ${LB.perMinute} a minute)`);
    const limit = Math.min(LB.maxLimit, o.limit ?? LB.defaultLimit);
    const watched = op === "watched";
    const rows = (Array.isArray(libraryData[op]) ? libraryData[op] : [])
      .filter((e) => plainObject(e) && e.adult !== true && typeof e.title === "string" && LB.kinds.includes(e.kind))
      .filter((e) => !watched || Number.isInteger(e.watchedAtMs))
      .filter((e) => o.kind === undefined || o.kind === null || e.kind === o.kind)
      // sinceMs is rounded down to the day and compared with the rounded time, as in the app: no finer time can be probed.
      .filter((e) => !watched || o.sinceMs === undefined || o.sinceMs === null || dayOf(e.watchedAtMs) >= dayOf(o.sinceMs))
      .sort((a, b) => (watched ? b.watchedAtMs - a.watchedAtMs : (b.savedAtMs || 0) - (a.savedAtMs || 0)));
    return rows.slice(0, limit).map((e) => libraryEntry(e, watched));
  }
  const libraryApi = Object.freeze({
    watched: (options) => libraryCall("watched", options),
    saved: (options) => libraryCall("saved", options),
    // Only a plugin that declares apiVersion 17 or later has it (contract.kinoLibrary.stats.apiVersion), as in the app.
    ...(featureApiVersion(manifest) >= SB.apiVersion ? { stats: (options) => libraryStatsCall(options) } : {}),
  });

  // --- kino.room (apiVersion 14, capability "room"): an in-memory room with two simulated members (createKitRoom). ---
  const roomApi = kitRoomApi(manifest, room || createKitRoom({ now }), { revoked: roomRevoked || env.KINO_ROOM_REVOKED === "1", callFunction, syncCall, now });

  // --- kino.ai (apiVersion 14, capability "ai", Task 8r): a fake text AI with the app's gates (kitAiApi). The origin is the export
  // running (kitCall, else [callFunction]) with its screen marks; a job's run is the export contract.kinoAi.fromJob. ---
  const aiApi = kitAiApi(manifest, {
    model: ai, revoked: aiRevoked, syncCall, env, now,
    origin: () => {
      const o = currentQrOrigin();
      const fn = o.fn ?? callFunction ?? undefined;
      return { ...o, fn, job: fn === contract.kinoAi.fromJob, takeRequest: kitJobRequest.getStore() };
    },
  });

  // --- kino.notifications (apiVersion 15, capability "notifications"): the bell, kept in [noticesFile] (notices.mjs). ---
  const notificationsApi = kitNotificationsApi(manifest, {
    file: noticesFile, revoked: notificationsRevoked, syncCall, env, now,
    origin: () => {
      const fn = currentQrOrigin().fn ?? callFunction ?? undefined;
      return { fn, job: fn === contract.kinoJobs.export };
    },
  });

  // --- kino.coins (apiVersion 16, capability "coins"): a pretend balance with the app's gates (coins.mjs). ---
  const coinsApi = kitCoinsApi(manifest, {
    revoked: coinsRevoked, env, now,
    origin: () => ({ fn: currentQrOrigin().fn ?? callFunction ?? undefined }),
  });

  // --- kino.identity (apiVersion 15, capability "identity"): a fake Telegram identity with the app's gates (kitIdentityApi). ---
  const identityApi = kitIdentityApi(manifest, {
    revoked: identityRevoked, syncCall, env, now, entryFile,
    origin: () => {
      const o = currentQrOrigin();
      const fn = o.fn ?? callFunction ?? undefined;
      return { ...o, fn, job: fn === contract.kinoAi.fromJob || kitJobRequest.getStore() !== undefined };
    },
  });

  // --- kino.manage (apiVersion 31, capability "manage"): the kit installs nothing, so a manager manages nothing here: updates()
  // answers an empty list and updateAll() starts no pass. Test the real thing in Kino (a manager pinned to an author key).
  const manageApi = Object.freeze({
    async updates() { await null; return { plugins: [], running: false, lastRun: null, lastResult: [] }; },
    async updateAll(opts) {
      await null;
      if (opts !== undefined && opts !== null && (typeof opts !== "object" || Array.isArray(opts))) { const e = new Error("kino.manage.updateAll: opts must be an object"); e.code = "bad_request"; throw e; }
      return { started: false, running: false };
    },
  });
  // --- kino.vault (apiVersion 28, capability "vault"): the plugin's own sealed secret. The real Kino runs the whole
  // exchange and resolves it by (pluginId, author); the kit hands back a fake you set with KINO_VAULT_SECRET (the JSON
  // secret) or makes get() throw KINO_VAULT_ERROR (a code like not_member, not_found or rate_limited). ---
  const vaultApi = Object.freeze({
    get: async () => {
      await null;
      const code = env.KINO_VAULT_ERROR;
      if (code) { const e = new Error(`kino.vault.get: ${code}`); e.code = code; throw e; }
      const raw = env.KINO_VAULT_SECRET;
      if (raw === undefined || raw === "") return null;
      try { return JSON.parse(raw); } catch { return raw; }
    },
  });

  // --- kino.player.queue (apiVersion 32, capability "queue"): the plugin's own music queue. The app's MusicQueueState and
  // PluginQueueBridge run the rules (queue.mjs mirrors them; test/queue-cases.json is the table both run); the kit holds one fake
  // queue you drive with `queue` (seed, press, next, askUpNext...). Present from the plugin's feature apiVersion 32 like
  // kino.vault (typeof kino.player === "object"); without the approved capability, switched off (KINO_QUEUE_REVOKED=1) or in a
  // job every call rejects not_allowed. Reads answer in any call while the plugin's music plays; a write only inside the
  // person's press (screenEvent, panelAction, playerSlotAction), whatever playerControl says. ---
  const QQ = contract.kinoQueue;
  const queueOff = queueRevoked || env.KINO_QUEUE_REVOKED === "1";
  const queueGranted = () => (manifest.capabilities || []).includes(QQ.capability) && featureApiVersion(manifest) >= QQ.apiVersion && !queueOff;
  let queueState = null;
  const queueEvents = [];
  const queueLog = (line) => kinoLog(line);
  const queueCtx = () => ({ servers: servers.map((s) => s.toString()), imageRefs: allowsImageRefs(manifest) });
  const queueRefuse = (code, message) => kinoError(code, message.startsWith("kino.player.queue") ? message : `kino.player.queue: ${message}`);
  const queueSnapshot = () => queueState.toJson();
  const recordQueueChanged = (reason) => queueEvents.push({ type: "queueChanged", reason, upcoming: queueState.upcoming.length, history: queueState.history.length });
  const recordTrackChanged = () => queueEvents.push({ type: "trackChanged", track: queueEntryJson(queueState.current), index: queueState.history.length });
  /** PluginQueueBridge.answer, check for check: the grant, a queue of this plugin's music, the write gate, the request, the change. */
  const queueAnswer = (req) => {
    if (!queueGranted()) throw queueRefuse("not_allowed", QQ.notAllowedMessage);
    if (queueState === null) throw queueRefuse("not_playing", QQ.notPlayingMessage);
    const text = JSON.stringify(req);
    if (text.length > QQ.maxRequestChars) throw queueRefuse("invalid_request", "the request is too large");
    const r = JSON.parse(text);
    if (r.op === "list") return queueSnapshot();
    if (!QQ.writes.includes(r.op)) throw queueRefuse("invalid_request", "unknown operation");
    const o = currentQueueOrigin();
    if (!queueWriteAllowed({ ...o, fn: o.fn ?? callFunction ?? undefined })) throw queueRefuse("not_allowed", QQ.writeRefusedMessage);
    const queueId = () => (typeof r.queueId === "string" && r.queueId.length > 0 && r.queueId.length <= 64 ? r.queueId : null);
    const done = (reason) => { recordQueueChanged(reason); return queueSnapshot(); };
    try {
      switch (r.op) {
        case "add": {
          if (!Array.isArray(r.tracks)) throw queueRefuse("invalid_request", "add takes tracks: an array");
          if (r.tracks.length === 0) throw queueRefuse("invalid_request", "add takes at least one track");
          if (r.tracks.length > QQ.maxPerCall) throw queueRefuse("too_many", `at most ${QQ.maxPerCall} tracks in one call`);
          const position = r.position === undefined || r.position === null || r.position === "end" ? "end" : r.position === "next" ? "next" : null;
          if (position === null) throw queueRefuse("invalid_request", `position is "next" or "end" (got ${String(r.position).slice(0, 20)})`);
          const parsed = queueTracksOf(r.tracks, queueCtx());
          if (!parsed.tracks.length) throw queueRefuse("invalid_request", "none of the tracks has a ref");
          queueState.add(parsed.tracks, position);
          return done("added");
        }
        case "remove": {
          const id = queueId();
          if (id === null) throw queueRefuse("invalid_request", "remove takes a queueId");
          queueState.remove(id);
          return done("removed");
        }
        case "move": {
          const id = queueId();
          if (id === null) throw queueRefuse("invalid_request", "move takes a queueId");
          if (!Number.isInteger(r.toIndex) || Math.abs(r.toIndex) > 2147483647) throw queueRefuse("invalid_request", "move takes an integer toIndex");
          queueState.move(id, r.toIndex);
          return done("moved");
        }
        case "playAt": {
          const id = queueId();
          if (id === null) throw queueRefuse("invalid_request", "playAt takes a queueId");
          const before = queueState.current.queueId;
          if (queueState.playAt(id) === null) throw queueRefuse("not_found", "track not found in the queue");
          const snapshot = done("playAt");
          if (queueState.current.queueId !== before) recordTrackChanged();
          return snapshot;
        }
        default:
          queueState.clear();
          return done("cleared");
      }
    } catch (e) {
      if (e instanceof QueueRefused) throw queueRefuse(e.code, e.message);
      throw e;
    }
  };
  // The prelude's own checks come first, before anything reaches Kino (prelude.js queueAdd).
  const queueCall = async (req) => { await null; return queueAnswer(req); };
  const playerApi = Object.freeze({
    queue: Object.freeze({
      list: async () => queueCall({ op: "list" }),
      add: async (tracks, options) => {
        await null;
        if (!Array.isArray(tracks)) throw kinoError("invalid_request", "kino.player.queue.add takes an array of tracks");
        if (tracks.length > QQ.maxPerCall) throw kinoError("too_many", `kino.player.queue.add takes at most ${QQ.maxPerCall} tracks`);
        const req = { op: "add", tracks };
        if (options !== null && typeof options === "object" && options.position !== undefined) req.position = options.position;
        return queueCall(req);
      },
      remove: async (queueId) => queueCall({ op: "remove", queueId }),
      move: async (queueId, toIndex) => queueCall({ op: "move", queueId, toIndex }),
      playAt: async (queueId) => queueCall({ op: "playAt", queueId }),
      clear: async () => queueCall({ op: "clear" }),
    }),
  });
  const queueTrackOfSeed = (e, own) => {
    const t = typeof e === "string" ? { ref: e } : e;
    return { track: { ref: t.ref, title: t.title ?? t.ref, artist: t.artist ?? "", still: t.still ?? "", runtimeMinutes: t.runtimeMinutes ?? 0, ...(t.ids ? { ids: t.ids } : {}) }, fromLibrary: !(own || t.own === true) };
  };
  const queueDriver = {
    /** A fake `timeoutMs` for askUpNext: contract.kinoQueue.timeoutMs. */
    timeoutMs: QQ.timeoutMs,
    /** The plugin askUpNext() asks when none is given (an object with the exports, as loadPlugin returns). */
    plugin: null,
    /** What a plugin's playerEvent would be told, in order: { type: "trackChanged", track, index } and { type: "queueChanged", reason, upcoming, history }. */
    events: queueEvents,
    /**
     * An album or a lone track starts playing: `{ current, upcoming?, history? }`, each entry a ref or a track object. Entries are
     * the album's library rows (never cut, never counted); `{ ref, own: true }` stands for a track the plugin put in itself.
     */
    seed({ current, upcoming = [], history = [] }) {
      queueEvents.length = 0;
      queueState = MusicQueueState.seed(queueTrackOfSeed(current), history.map((e) => queueTrackOfSeed(e)), upcoming.map((e) => queueTrackOfSeed(e)));
      // QueuePlayback.announce: the queue's first current track is told to the plugin once, as every later one is.
      recordTrackChanged();
      return queueDriver;
    },
    /** The queue ends (something else plays, or the person stops): the plugin's calls answer not_playing. */
    end() { queueState = null; },
    get state() { return queueState; },
    granted: queueGranted,
    /** Runs `fn` as the person's own press in export `as` (default screenEvent; or panelAction, playerSlotAction): the only calls that may write. */
    press(fn, { as = "screenEvent" } = {}) {
      if (as === "screenEvent") return kitCall.run(as, () => kitScreenCall.run({ press: true, tick: false }, fn));
      return kitCall.run(as, () => kitPanelPress.run(true, fn));
    },
    /** The player moves on to the next / previous track of the queue (a trackChanged for the plugin); null at the end. */
    next() { const e = queueState.next(); if (e) recordTrackChanged(); return e && e.track; },
    previous() { const e = queueState.previous(); if (e) recordTrackChanged(); return e && e.track; },
    markAsking() { queueState.markAsking(); },
    appendUpNext(tracks) {
      const kept = queueTracksOf(tracks, queueCtx()).tracks;
      queueState.appendUpNext(kept);
      // QueuePlayback.maybeAskUpNext: any non-empty answer is an onChanged("upNext"), even when none of it fits.
      if (kept.length) recordQueueChanged("upNext");
    },
    upNextFailed() { queueState.upNextFailed(); },
    wantsUpNext() { return queueState !== null && queueState.wantsUpNext(); },
    get suppressed() { return queueState.suppressed; },
    set suppressed(v) { queueState.suppressed = v === true; },
    /**
     * Kino asks the plugin what plays next, as PluginUpNextSource does: only a granted plugin that exports upNext, while the queue
     * wants it (no upcoming, fewer than maxEmptyUpNext empty or failed answers in a row, not suppressed). Resolves
     * `{ answer: "tracks" | "empty" | "failed" | "notAsked", tracks, dropped }`; the tracks are appended to the queue.
     */
    async askUpNext(plugin = queueDriver.plugin) {
      const none = { answer: "notAsked", tracks: [], dropped: 0 };
      if (queueState === null || !queueGranted() || !plugin || typeof plugin[QQ.exports.upNext] !== "function" || !queueState.wantsUpNext()) return none;
      queueState.markAsking();
      const arg = JSON.parse(JSON.stringify({ current: queueEntryJson(queueState.current), queue: queueSnapshot() }));
      let timer;
      let out;
      try {
        out = await Promise.race([
          kitCall.run(QQ.exports.upNext, () => plugin[QQ.exports.upNext](arg)),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`upNext: still busy after ${queueDriver.timeoutMs} ms`)), queueDriver.timeoutMs); }),
        ]);
      } catch (e) {
        queueLog(`upNext failed: ${e && e.message}`);
        queueState.upNextFailed();
        return { ...none, answer: "failed" };
      } finally { clearTimeout(timer); }
      let text;
      try { text = out === undefined ? "" : JSON.stringify(out); } catch { text = undefined; }
      if (text === undefined || (text !== "" && text !== "null" && !(out !== null && typeof out === "object"))) {
        // Not JSON the app can read as an object or an array.
        queueState.upNextFailed();
        return { ...none, answer: "failed" };
      }
      const list = queueTracksOf(out !== null && typeof out === "object" && !Array.isArray(out) ? out.tracks : null, queueCtx());
      queueState.appendUpNext(list.tracks);
      if (!list.tracks.length) return { answer: "empty", tracks: [], dropped: list.dropped };
      recordQueueChanged("upNext");
      return { answer: "tracks", tracks: list.tracks, dropped: list.dropped };
    },
  };

  // --- kino.ws (apiVersion 13, capability "socket"): the app's PluginWebSocket over Node's global WebSocket. wss:// only,
  // a host the manifest declares (never an IP literal or a local name, which cannot be declared), at most
  // contract.socket.maxSockets open, at most contract.socket.maxQueuedBytes queued unread (then `limit`). ---
  const wsApi = (() => {
    if (!(manifest.capabilities || []).includes("socket") || typeof WebSocket !== "function") return null;
    const C = contract.socket;
    let live = 0;
    // Frames as strings (contract.socket.encodings), as the app's prelude.js and WsFrames: an object with `encoding`
    // "hex" or "base64" is the only option; the cap is on the decoded size; decoding is strict (canonical form only).
    const wsEncoding = (opts) => {
      if (opts === null || typeof opts !== "object") return null;
      const e = opts.encoding;
      if (e === undefined || e === null) return null;
      if (!C.encodings.includes(e)) throw kinoError("invalid_request", 'encoding must be "hex" or "base64"');
      return e;
    };
    const wsEncodedBytes = (s, encoding) => {
      const n = s.length;
      if (encoding === "hex") return (n + 1) >> 1;
      const pad = n > 0 && s.charCodeAt(n - 1) === 61 ? (n > 1 && s.charCodeAt(n - 2) === 61 ? 2 : 1) : 0;
      return (n >> 2) * 3 + (n % 4 === 0 ? 0 : (n % 4) - 1) - pad;
    };
    const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const wsDecode = (s, encoding) => {
      if (encoding === "hex") {
        if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw kinoError("invalid_request", "the frame is not valid hex");
        return new Uint8Array(Buffer.from(s, "hex"));
      }
      const bad = () => kinoError("invalid_request", "the frame is not valid base64");
      if (s.length % 4 !== 0) throw bad();
      const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
      if (!/^[A-Za-z0-9+/]*$/.test(s.slice(0, s.length - pad))) throw bad();
      if (pad > 0 && (B64.indexOf(s[s.length - pad - 1]) & (pad === 2 ? 15 : 3)) !== 0) throw bad();
      return new Uint8Array(Buffer.from(s, "base64"));
    };
    const open = (url, options) => new Promise((resolve, reject) => {
      let u;
      try { u = new URL(String(url)); } catch { reject(kinoError("invalid_request", "invalid URL")); return; }
      if (u.protocol !== "wss:") { reject(kinoError("not_https", "only wss:// is allowed")); return; }
      const literal = /^[\d.]+$/.test(u.hostname) || u.hostname.includes(":") || u.hostname.startsWith("[");
      if (literal || !hostMatches(u.hostname, manifest.hosts)) { reject(hostRefused("host not allowed: " + u.hostname, u.hostname)); return; }
      // As PluginHttp.authorizeSocket: wss on port 443 only (URL drops the default port, so "" is 443).
      if (u.port !== "" && u.port !== "443") { reject(hostRefused("only port 443 is allowed for wss://", u.hostname)); return; }
      if (live >= C.maxSockets) { reject(kinoError("limit", `too many open sockets (at most ${C.maxSockets})`)); return; }
      live++;
      const protocol = options && typeof options.protocol === "string" && options.protocol ? options.protocol : undefined;
      const sock = protocol ? new WebSocket(u.href, protocol) : new WebSocket(u.href);
      sock.binaryType = "arraybuffer";
      const queue = [];
      let queued = 0, waiter = null, reason = null, settled = false;
      const end = (why) => { if (reason === null) { reason = why; live--; } if (waiter) { const w = waiter; waiter = null; w(); } };
      sock.addEventListener("message", (ev) => {
        const frame = typeof ev.data === "string" ? new TextEncoder().encode(ev.data) : new Uint8Array(ev.data);
        if (reason !== null) return;
        queued += frame.length;
        if (queued > C.maxQueuedBytes) { end("limit"); try { sock.close(); } catch { /* already closing */ } return; }
        queue.push(frame);
        if (waiter) { const w = waiter; waiter = null; w(); }
      });
      sock.addEventListener("close", () => end("closed"));
      sock.addEventListener("error", () => { if (!settled) { settled = true; end("closed"); reject(kinoError("network", "network error")); } });
      sock.addEventListener("open", () => {
        settled = true;
        resolve(Object.freeze({
          send: async (data, options) => {
            const encoding = wsEncoding(options);
            if (typeof data === "string" && encoding !== null) {
              if (wsEncodedBytes(data, encoding) > C.maxSendBytes) throw kinoError("too_large", "frame too large");
              const frame = wsDecode(data, encoding);
              if (reason !== null || sock.readyState !== 1) throw kinoError("closed", "the socket is closed");
              sock.send(frame);
              return;
            }
            if (!isUint8Array(data)) throw kinoError("invalid_request", encoding === null ? "send() takes a Uint8Array" : "send() takes a Uint8Array or an encoded string");
            if (data.length > C.maxSendBytes) throw kinoError("too_large", "frame too large");
            if (reason !== null || sock.readyState !== 1) throw kinoError("closed", "the socket is closed");
            sock.send(data);
          },
          recv: async (timeoutMs, options) => {
            const encoding = wsEncoding(options);
            const ms = Math.min(timeoutMs === undefined ? 30000 : Number.isInteger(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 0, C.maxRecvMs);
            if (queue.length === 0 && reason === null) {
              await new Promise((r) => { const t = setTimeout(() => { waiter = null; r(); }, ms); waiter = () => { clearTimeout(t); r(); }; });
            }
            if (queue.length > 0) {
              const f = queue.shift();
              queued -= f.length;
              return encoding === null ? f : Buffer.from(f.buffer, f.byteOffset, f.length).toString(encoding === "hex" ? "hex" : "base64");
            }
            if (reason !== null) throw kinoError(reason, "the socket is closed");
            return null;
          },
          close: async () => { end("closed"); try { sock.close(); } catch { /* already closed */ } },
        }));
      });
    });
    return Object.freeze({ open });
  })();

  // --- kino.catalog (apiVersion 13, capability "catalog"): the app's PluginCatalogDb mirrored in memory (catalogAnswer
  // below), behind the same wrapper the app's prelude.js puts in front of it. Undefined without the capability. ---
  // A manifest with "catalogLarge": true (beside the capability) gets contract.catalog.large's limits and the free-space guard:
  // the `catalogFreeBytes` option is the device's free bytes (a number, or a function answering one), else the kit's own disk.
  const catalogApi = (manifest.capabilities || []).includes("catalog")
    ? catalogKino(newCatalogState(undefined, { large: manifest.catalogLarge === true, freeBytes: catalogFreeBytes }), {
      // kino.catalog.importFile: the download is kino.fetch's own gated path; a sealed key marker opens here, never reaching the plugin.
      download: async (url) => {
        // Its own cap (32 MiB) and 10 min call, the raw bytes: not kino.fetch's body cap, timeout or redacted twin.
        const r = await fetchGated(url, {}, { raw: true, cap: contract.catalog.importMaxFileBytes, timeoutMs: 600000 });
        if (r.status < 200 || r.status > 299) throw Object.assign(new Error("HTTP " + r.status), { code: "network" });
        return r.bytes;
      },
      openKey: (key, keyEncoding) => {
        const sealed = pluginSecrets && pluginSecrets.containsMarker(key);
        return { plain: sealed ? pluginSecrets.substitute(key) : key, encoding: (sealed && pluginSecrets.cipherKeyEncoding(key)) || keyEncoding || "hex" };
      },
      now,
    })
    : null;

  // --- kino.qr (apiVersion 13, capability "qrScan"): the app's PluginQrScanner behind its prelude wrapper. Node has no
  // camera: the `qrScan` option of createKino is the person, `async ({ title, titleEn }) =>` the scanned text or null (a
  // cancel); it may throw a kinoError (permission_denied, ...). Without it, and on a TV (device "tv"), the scan is
  // unavailable, as on a device without a camera. A text the app would not accept (empty, over contract.qr.maxScanChars)
  // is not taken: the app's scanner would keep looking until its timeout, so the kit answers timeout at once. ---
  // FORMAT_RANGES (prelude.js has the same list): the characters a title may not hold (every ISO control, every Unicode
  // format character, the line and paragraph separators). Where a scan may start is qrScanOriginAllowed (kit-call.mjs).
  const QR_REFUSED = [[0x00AD, 0x00AD], [0x0600, 0x0605], [0x061C, 0x061C], [0x06DD, 0x06DD], [0x070F, 0x070F], [0x0890, 0x0891], [0x08E2, 0x08E2],
    [0x180E, 0x180E], [0x200B, 0x200F], [0x2028, 0x202E], [0x2060, 0x2064], [0x2066, 0x206F], [0xFEFF, 0xFEFF], [0xFFF9, 0xFFFB],
    [0x110BD, 0x110BD], [0x110CD, 0x110CD], [0x13430, 0x1343F], [0x1BCA0, 0x1BCA3], [0x1D173, 0x1D17A], [0xE0001, 0xE0001], [0xE0020, 0xE007F]];
  const qrRefusedChar = (v) => [...v].some((ch) => { const cp = ch.codePointAt(0); return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || QR_REFUSED.some(([a, b]) => cp >= a && cp <= b); });
  const QR_KIT_MAX_IGNORED = 10;
  const qrApi = (() => {
    if (!(manifest.capabilities || []).includes(contract.qr.capability)) return null;
    const Q = contract.qr;
    let open = false;
    const scan = async (options) => {
      await null;
      const o = options === undefined || options === null ? {} : options;
      if (typeof o !== "object") throw kinoError("invalid_request", "kino.qr.scan takes { title, titleEn }");
      const ask = {};
      for (const k of ["title", "titleEn"]) {
        const v = o[k];
        if (v === undefined || v === null) continue;
        if (typeof v !== "string") throw kinoError("invalid_request", `kino.qr.scan: ${k} must be a string`);
        if (v.length > Q.maxTitleChars) throw kinoError("invalid_request", `kino.qr.scan: ${k} is over ${Q.maxTitleChars} characters`);
        if (qrRefusedChar(v)) throw kinoError("invalid_request", `kino.qr.scan: ${k} holds a control or formatting character`);
        ask[k] = v.trim();
      }
      // The app's order: the request, the device, where the call comes from, the open scan.
      if (kinoDevice === "tv" || typeof qrScan !== "function") throw kinoError("unavailable", "kino.qr.scan: this device can't scan a QR code (a TV, or a device without a camera)");
      if (!qrScanOriginAllowed(currentQrOrigin())) throw kinoError("not_allowed", "kino.qr.scan only runs from a settings action, panelAction or screenEvent the person pressed");
      if (open) throw kinoError("busy", "kino.qr.scan: a scan is already open");
      open = true;
      try {
        // A code the app would not take (empty, or over maxScanChars) is ignored there and the scanner keeps looking: the
        // fake is asked again with invalid: true, and after QR_KIT_MAX_IGNORED of them the kit answers the app's timeout.
        let invalid = false;
        for (let i = 0; i <= QR_KIT_MAX_IGNORED; i++) {
          const text = await qrScan({ title: ask.title || "", titleEn: ask.titleEn || "", ...(invalid ? { invalid: true } : {}) });
          if (text === null || text === undefined) return null;
          if (typeof text === "string" && text.length > 0 && text.length <= Q.maxScanChars) return text;
          invalid = true;
        }
        throw kinoError("timeout", `kino.qr.scan: nothing was scanned in ${Q.timeoutMs / 1000} s`);
      } finally {
        open = false;
      }
    };
    return Object.freeze({ scan });
  })();

  // --- kino.theme (apiVersion 37, contract.theme): the function form of go.applyImageTheme. The app asks the person in its own
  // sheet; the kit has no person, so it prints what Kino would do and answers { applied: true }. The request is the go's value,
  // checked by the shared validator (a TypeError, as the prelude throws). Where it may run is the QR rule minus panelAction.
  const themeApi = (() => {
    if (featureApiVersion(manifest) < contract.theme.apiVersion) return null;
    const T = contract.theme;
    const call = async (fn, o) => {
      await null;
      if (o === null || typeof o !== "object" || Array.isArray(o)) throw new TypeError(`kino.theme.${fn} takes an object`);
      const { name, colors, fit, dim } = o;
      let image;
      if (fn === "applyFromUrl") image = { url: o.url };
      else {
        if (typeof o.base64 !== "string") throw new TypeError("kino.theme.applyFromImage: base64 must be a string");
        // Prelude's cap: the base64 of maxDataBytes, a data: prefix not counted.
        if (o.base64.replace(/^data:[^,]*,/, "").length > Math.ceil(T.maxDataBytes / 3) * 4) throw new TypeError(`kino.theme.applyFromImage: base64 is over ${T.maxDataBytes} bytes`);
        image = { data: o.base64, ...(o.mime !== undefined ? { mime: o.mime } : {}) };
      }
      let why = null;
      const go = applyImageThemeGoOf({ name, image, ...(colors !== undefined ? { colors } : {}), ...(fit !== undefined ? { fit } : {}), ...(dim !== undefined ? { dim } : {}) }, true, (m) => { why = m; });
      if (go === null) throw new TypeError(`kino.theme.${fn}: ${why}`);
      const o2 = currentQrOrigin();
      if (!T.fromExports.includes(o2.fn) || !qrScanOriginAllowed(o2)) return { applied: false, error: "not_allowed" };
      process.stderr.write(`· kino.theme: Kino would ${go.image.url ? `fetch ${go.image.url}` : `decode the ${go.image.mime} you sent`}, and ask the person "${go.name}"\n`);
      return { applied: true };
    };
    return Object.freeze({ applyFromUrl: (o) => call("applyFromUrl", o), applyFromImage: (o) => call("applyFromImage", o) });
  })();

  // --- kino.web (apiVersion 41, contract.kinoWeb): only a plugin with a screen.web page. The kit opens no page, so a post is
  // printed and answers false (no page open), as the app does with the game closed; past the bridge's caps it rejects too_large. ---
  const webApi = (() => {
    if (!(manifest.apiVersion >= contract.kinoWeb.apiVersion) || !manifest.screen?.web) return null;
    return Object.freeze({
      post: async (message) => {
        await null;
        let text;
        try { text = JSON.stringify(message); } catch { text = undefined; }
        if (typeof text !== "string") throw new TypeError("kino.web.post takes a value JSON can carry");
        // The bridge's caps (WebBridge.MAX_MESSAGE_CHARS, MAX_DEPTH): characters, and [ / { nesting outside strings.
        let depth = 0, max = 0, inStr = false, esc = false;
        for (const ch of text) {
          if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; }
          else if (ch === '"') inStr = true;
          else if (ch === "[" || ch === "{") max = Math.max(max, ++depth);
          else if (ch === "]" || ch === "}") depth--;
        }
        if (text.length > 4 * 1024 * 1024 + 64 * 1024 || max > 66) throw kinoError("too_large", "kino.web.post: the message is past the bridge's caps");
        process.stderr.write(`· kino.web.post: Kino would push ${text.slice(0, 200)} to the game page (none is open in the kit)\n`);
        return false;
      },
    });
  })();

  // --- kino.progress (apiVersion 22, capability "progress"): the app's PluginProgress (the argument rules), PluginProgressStore
  // (what is kept) and PluginProgressBridge (the answers), in memory for this run. Kino draws nothing from it: the plugin builds
  // its own shelf from `list`, and `resume` is its own opaque JSON that is handed back as it was set. Limits and codes are
  // contract.kinoProgress. The kit writes nothing to disk, so "at most every 2 s" and the 20 sets a second (coalesced in the app,
  // never an error) have nothing to do here. A poster is kept only when it is an https address; anything else costs only the poster. ---
  const progressApi = (() => {
    if (!(manifest.capabilities || []).includes(contract.kinoProgress.capability)) return null;
    const G = contract.kinoProgress;
    const MAX_TITLE_CHARS = 200; // PluginOutput.MAX_TITLE_CHARS, the app's cap for an item's title
    const idRe = new RegExp(G.idPattern);
    const rows = new Map(); // id -> { fraction ppm, title, poster, label, labelEn, resume (JSON text), done, at }
    const err = (code, message) => kinoError(code, `kino.progress: ${message}`);
    const bad = (message) => err("bad_request", message);
    const ppm = (f) => Math.min(1_000_000, Math.max(0, Math.round(f * 1_000_000)));
    const unit = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
    const text = (o, key, max) => {
      const v = o[key];
      if (v === undefined || v === null) return null;
      if (typeof v !== "string") throw bad(`${key} must be a string`);
      if (v.length > max) throw bad(`${key} is over ${max} characters`);
      return v;
    };
    const idOf = (id) => {
      if (typeof id !== "string" || !idRe.test(id)) throw bad("id must be 1 to 128 characters of A-Z a-z 0-9 . _ ~ -");
      return id;
    };
    const view = (id, r) => ({
      id, fraction: r.ppm / 1_000_000, done: r.done, updatedAtMs: r.at,
      ...(r.title !== null ? { title: r.title } : {}),
      ...(r.poster !== null ? { poster: r.poster } : {}),
      ...(r.label !== null ? { label: r.label } : {}),
      ...(r.labelEn !== null ? { labelEn: r.labelEn } : {}),
      ...(r.resume !== null ? { resume: JSON.parse(r.resume) } : {}),
    });
    const set = async (o) => {
      if (o === null || typeof o !== "object" || Array.isArray(o)) throw bad("the argument must be an object");
      const id = idOf(o.id);
      const fraction = unit(o.fraction);
      if (fraction === null) throw bad("fraction must be a finite number from 0 to 1");
      const title = text(o, "title", MAX_TITLE_CHARS);
      const label = text(o, "label", G.maxLabelChars);
      const labelEn = text(o, "labelEn", G.maxLabelChars);
      // The app seals a KinoImageRef of this plugin ({ source: "plugin", handle }) into an address of its own and keeps an https
      // string; the kit keeps the same two (a ref as a stand-in string). Anything else costs only the poster.
      const ref = o.poster !== null && typeof o.poster === "object" && o.poster.source === "plugin" && typeof o.poster.handle === "string" && o.poster.handle ? `kino-image:plugin:${o.poster.handle}` : null;
      const poster = ref ?? (typeof o.poster === "string" && /^https:\/\/[^\s/]+/i.test(o.poster) ? o.poster : null);
      let resume = null;
      if (o.resume !== undefined && o.resume !== null) {
        let s;
        try { s = JSON.stringify(o.resume); } catch { s = undefined; }
        if (typeof s !== "string") throw bad("resume must be a JSON value");
        if (Buffer.byteLength(s, "utf8") > G.maxResumeBytes) throw err("too_large", `resume is over ${G.maxResumeBytes} bytes`);
        resume = s;
      }
      if (o.done !== undefined && o.done !== null && typeof o.done !== "boolean") throw bad("done must be a boolean");
      const doneAt = o.doneAt === undefined || o.doneAt === null ? null : unit(o.doneAt);
      if (o.doneAt !== undefined && o.doneAt !== null && doneAt === null) throw bad("doneAt must be a finite number from 0 to 1");
      const done = typeof o.done === "boolean" ? o.done : fraction >= (doneAt ?? G.doneAtDefault);

      const live = rows.get(id);
      const next = { ppm: ppm(fraction), title: title ?? live?.title ?? null, poster: poster ?? live?.poster ?? null, label, labelEn, resume, done, at: now() };
      if (live && ["ppm", "title", "poster", "label", "labelEn", "resume", "done"].every((k) => live[k] === next[k])) return;
      rows.delete(id); // a re-set moves to the end, so ties in the activity time keep the order the sets came in
      rows.set(id, next);
      // Over the cap, the oldest by last activity go (the first of equals is the one set earliest).
      while (rows.size > G.maxElements) {
        let oldest = null;
        for (const [k, r] of rows) if (oldest === null || r.at < rows.get(oldest).at) oldest = k;
        rows.delete(oldest);
      }
    };
    const get = async (id) => {
      const r = rows.get(idOf(id));
      return r ? Object.freeze(view(id, r)) : null;
    };
    const clear = async (id) => { rows.delete(idOf(id)); };
    const list = async (options) => {
      let limit = G.listLimitDefault;
      let since = 0;
      if (options !== undefined && options !== null) {
        if (typeof options !== "object" || Array.isArray(options)) throw bad("the options must be an object");
        if (options.limit !== undefined && options.limit !== null) {
          const l = options.limit;
          if (typeof l !== "number" || !Number.isInteger(l) || l < 1 || l > G.listLimitMax) throw bad(`limit must be a whole number from 1 to ${G.listLimitMax}`);
          limit = l;
        }
        if (options.sinceMs !== undefined && options.sinceMs !== null) {
          const s = options.sinceMs;
          if (typeof s !== "number" || !Number.isFinite(s) || s < 0) throw bad("sinceMs must be a finite number >= 0");
          since = s;
        }
      }
      return [...rows].filter(([, r]) => r.at >= since)
        .sort(([ia, a], [ib, b]) => b.at - a.at || (ia < ib ? -1 : ia > ib ? 1 : 0))
        .slice(0, limit).map(([id, r]) => Object.freeze(view(id, r)));
    };
    return Object.freeze({ set, get, clear, list });
  })();

  // --- kino.files (apiVersion 21, capability "files"): the app's PluginFilesBridge behind its prelude wrapper. Node has no picker:
  // the files that are in the folder named by the `filesDir` option of createKino (else KINO_FILES_DIR, else ./.kino-files) are what
  // "the person picks": `pick` hands out the files there in name order (all of them with multiple, else the next one not handed out
  // yet), `pickFolder` the next sub-folder. Where a pick may start is the QR rule (qrScanOriginAllowed). Handles, limits and error
  // codes are contract.files. `copy: true` is accepted and the handle says `copied`; nothing is copied (the folder is the store). ---
  const filesApi = (() => {
    if (!(manifest.capabilities || []).includes(contract.files.capability)) return null;
    const F = contract.files;
    const root = filesDir ?? process.env.KINO_FILES_DIR ?? ".kino-files";
    const EXT = {
      book: ["epub", "mobi", "azw", "azw3", "pdf", "cbz", "cbr", "fb2", "djvu", "txt", "rtf"],
      video: ["mp4", "mkv", "webm", "avi", "mov", "m4v", "ts", "mpg", "mpeg", "wmv", "flv", "3gp"],
      audio: ["mp3", "flac", "ogg", "oga", "m4a", "opus", "wav", "aac", "wma", "mka"],
      image: ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif", "heic"],
      subtitle: ["srt", "vtt", "ass", "ssa", "sub"],
    };
    const kindOf = (name) => {
      const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
      for (const k of Object.keys(EXT)) if (EXT[k].includes(ext)) return k;
      return "other";
    };
    const handles = new Map();
    const folders = new Map();
    const err = (code, message) => kinoError(code, message);
    const cleanKinds = (kinds) => {
      if (kinds === undefined) return null;
      if (!Array.isArray(kinds) || kinds.some((k) => !F.kinds.includes(k))) throw err("invalid_request", `kino.files: kinds are ${F.kinds.join(", ")}`);
      return kinds;
    };
    const wanted = (kinds, kind) => kinds === null || kinds.includes(kind);
    const idOf = (id) => {
      if (typeof id !== "string" || id.length < 1 || id.length > 64) throw err("invalid_request", "kino.files: the id must be a string");
      return id;
    };
    const handleOf = (h) => Object.freeze({ id: h.id, name: h.name, size: h.size, mime: "", kind: h.kind, copied: h.copied, addedAt: h.addedAt, ...(h.folder ? { folder: h.folder } : {}) });
    const filesIn = (dir) => {
      if (!existsSync(dir)) return [];
      return readdirSync(dir).sort().filter((n) => statSync(join(dir, n)).isFile()).map((n) => ({ name: n, path: join(dir, n), size: statSync(join(dir, n)).size }));
    };
    const mint = (f, extra) => {
      const known = [...handles.values()].find((h) => h.path === f.path && (h.folder ?? null) === (extra.folder ?? null));
      if (known) return known;
      const h = { id: `f${handles.size + 1}${Math.abs([...f.path].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7)).toString(16)}`, name: f.name, path: f.path, size: f.size, kind: kindOf(f.name), copied: extra.copied === true, addedAt: Date.now(), folder: extra.folder };
      handles.set(h.id, h);
      return h;
    };
    const gesture = () => {
      if (!qrScanOriginAllowed(currentQrOrigin())) throw err("not_allowed", "kino.files.pick only runs from a settings action, panelAction or screenEvent the person pressed");
    };
    const need = (id) => handles.get(idOf(id)) ?? (() => { throw err("denied", "kino.files: no file with that id belongs to this plugin"); })();
    const bytesOf = (id, options) => {
      const h = need(id);
      if (options !== undefined && (options === null || typeof options !== "object")) throw err("invalid_request", "kino.files.read takes { start, end }");
      const size = existsSync(h.path) ? statSync(h.path).size : -1;
      if (size < 0) throw err("gone", "kino.files: the file is gone (it was moved or deleted)");
      const start = Math.min(Math.max(Math.floor(Number(options?.start ?? 0)), 0), size);
      const end = Math.min(Math.max(Math.floor(Number(options?.end ?? size)), start), size);
      if (end - start > F.maxReadBytes) throw err("too_large", `kino.files: a read is at most ${F.maxReadBytes} bytes; ask for a smaller range`);
      return readFileSync(h.path).subarray(start, end);
    };
    return Object.freeze({
      pick: async (options) => {
        const kinds = cleanKinds(options?.kinds);
        gesture();
        const all = filesIn(root).filter((f) => wanted(kinds, kindOf(f.name)));
        const fresh = all.filter((f) => ![...handles.values()].some((h) => h.path === f.path && !h.folder));
        const chosen = options?.multiple === true ? all.slice(0, F.maxPickAtOnce) : (fresh[0] ?? all[0] ? [fresh[0] ?? all[0]] : []);
        return Object.freeze(chosen.map((f) => handleOf(mint(f, { copied: options?.copy === true }))));
      },
      pickFolder: async (options) => {
        cleanKinds(options?.kinds);
        gesture();
        const dirs = existsSync(root) ? readdirSync(root).sort().filter((n) => statSync(join(root, n)).isDirectory()) : [];
        const next = dirs.find((n) => !folders.has(n)) ?? dirs[0];
        if (next === undefined) return null;
        if (!folders.has(next)) folders.set(next, { id: `d${folders.size + 1}`, name: next, path: join(root, next), addedAt: Date.now() });
        const f = folders.get(next);
        return Object.freeze({ id: f.id, name: f.name, addedAt: f.addedAt });
      },
      list: async (options) => {
        const kinds = cleanKinds(options?.kinds);
        if (options?.folder !== undefined) {
          const f = [...folders.values()].find((d) => d.id === idOf(options.folder));
          if (!f) throw err("denied", "kino.files: no folder with that id belongs to this plugin");
          return Object.freeze(filesIn(f.path).filter((x) => wanted(kinds, kindOf(x.name))).map((x) => handleOf(mint(x, { folder: f.id }))));
        }
        return Object.freeze([...handles.values()].filter((h) => !h.folder && wanted(kinds, h.kind)).sort((a, b) => b.addedAt - a.addedAt).map(handleOf));
      },
      folders: async () => Object.freeze([...folders.values()].map((f) => Object.freeze({ id: f.id, name: f.name, addedAt: f.addedAt }))),
      info: async (id) => handleOf(need(id)),
      read: async (id, options) => new Uint8Array(bytesOf(id, options)),
      readText: async (id, options) => Buffer.from(bytesOf(id, options)).toString("utf8"),
      forget: async (id) => {
        const key = idOf(id);
        if (handles.delete(key)) return;
        const d = [...folders.entries()].find(([, f]) => f.id === key);
        if (!d) throw err("denied", "kino.files: no file with that id belongs to this plugin");
        folders.delete(d[0]);
        for (const [k, h] of handles) if (h.folder === key) handles.delete(k);
      },
      url: (id) => `${F.urlScheme}${idOf(id)}`,
    });
  })();

  // --- kino.visualBrowser (apiVersion 20, manifest "visualBrowser": true): the app's PluginVisualBrowser behind its prelude wrapper.
  // Node has no window: the `visualBrowser` option of createKino is the person, `async (ask) =>` the window's result
  // `{ status, finalUrl?, cookies?, html? }` (or null for a closed window; it may throw). `ask` is what Kino's sheet would show: { options, hosts }.
  // Without the option, and on a TV, `available` is false and open() throws unavailable. Everything else (the request's rules, the
  // cookie caps, storeAs and what the script may see) is visual-browser.mjs. With storeAs the app writes the setting once the call has
  // ended; the kit does it on the next turn of the event loop. Undefined without the manifest key or below apiVersion 20, like the app. ---
  const visualBrowserApi = (() => {
    const VB = contract.visualBrowser;
    if (manifest.visualBrowser !== true || !(manifest.apiVersion >= VB.apiVersion)) return null;
    const passwords = (manifest.settings || []).filter((x) => x.type === "password");
    const secretMax = Object.fromEntries(passwords.map((x) => [x.key, contract.settings.types.password.maxChars]));
    const available = typeof visualBrowser === "function";
    let open = false;
    // With an approved fetchHosts "any" the sheet names the start URL's host first when no declared host covers it (no new text).
    const sheetHosts = (url) => {
      const h = new URL(url).hostname;
      return [...(anyHost && !hostMatches(h, manifest.hosts || []) ? [h] : []), ...(manifest.hosts || [])];
    };
    const openWindow = async (options) => {
      await null;
      const parsed = visualBrowserOptions(options, manifest.hosts || [], passwords.map((x) => x.key), anyHost);
      if (parsed.error) throw kinoError("bad_args", parsed.error);
      if (!available) throw kinoError("unavailable", "kino.visualBrowser.open: this device can't open a browser window for the person (without a WebView to show it on)");
      if (!qrScanOriginAllowed(currentQrOrigin())) throw kinoError("forbidden", VISUAL_BROWSER_ONLY_FROM);
      if (open) throw kinoError("busy", "kino.visualBrowser.open: a window is already open");
      open = true;
      try {
        const r = (await visualBrowser({ options: parsed.options, hosts: sheetHosts(parsed.options.url) })) || { status: "closed" };
        // thenEvent: after the write, the `deliverScreenEvent(name, arg)` option of createKino stands in for the open screen's session.
        const fromScreen = currentQrOrigin().screen;
        const answer = visualBrowserAnswer(parsed.options, r, (pieces, then) => {
          // The app writes every piece in ONE save; a setting the text does not reach is emptied only if it holds a value.
          setImmediate(() => {
            for (const [setting, text] of Object.entries(pieces)) if (text !== "" || (values[setting] ?? "") !== "") values[setting] = text;
            if (then && typeof deliverScreenEvent === "function") deliverScreenEvent(then.event, then.arg);
          });
        }, secretMax, fromScreen);
        if (answer.error) throw kinoError(answer.error.code, answer.error.message);
        return answer;
      } finally {
        open = false;
      }
    };
    return Object.freeze({ open: Object.freeze(openWindow), available });
  })();

  const kino = Object.freeze({
    apiVersion: contract.apiVersion,
    appVersion,
    lang,
    // contract.additiveFromApp["kino.pluginApiVersion"]: the plugin's feature apiVersion (base or highest applied enhancement).
    pluginApiVersion: featureApiVersion(manifest),
    // contract.additiveFromApp["kino.pluginVersion"] / ["kino.pluginRepo"]: the manifest's version, and "owner/name" of a
    // GitHub install (the `pluginRepo` option; null, as for a plugin not installed from GitHub).
    pluginVersion: manifest.version,
    pluginRepo,
    // Kino 0.9.55 (contract.additiveFromApp["kino.fetchAnyHost"]): true when this install's kino.fetch reaches any public host.
    fetchAnyHost: anyHost,
    // Kino 0.9.55 (contract.additiveFromApp["kino.device"]): the UI Kino shows, "phone" or "tv".
    device: kinoDevice,
    // Kino 0.9.55 (contract.additiveFromApp["kino.seed"]): share one anonymous guest session; the kit only reports what Kino would keep.
    seed: kinoSeed,
    // Kino 0.9.74 (contract.additiveFromApp["kino.sync.remoteChanged"]): a realtime syncProvider signals its remote changed.
    sync: kinoSync,
    // contract.additiveFromApp["kino.haptics.vibrate"]: vibration while the plugin's own screen is on display.
    haptics: kinoHaptics,
    // apiVersion 14 (contract.manifest.screen.widgets): the widgets this Kino draws (their older names) and the type names the
    // docs list (contract.manifest.screen.aliases.names), for feature detection; `version` is the screen contract's own, 1
    // until a widget changes meaning. httpImages (contract.additiveFromApp["kino.screen.httpImages"], Kino 0.9.88):
    // a screen's pictures may be http on a public host, as a poster; the kit checks them that way (screen.mjs screenPicture).
    screen: Object.freeze({ widgets: Object.freeze([...contract.manifest.screen.widgets]), names: Object.freeze([...contract.manifest.screen.aliases.names]), version: 1, [contract.manifest.screen.httpImages.flag]: true, [contract.manifest.screen.videoStartAtMs.flag]: true }),
    fetch: fetchGated,
    fetchConnectTo: true,
    html: Object.freeze({
      select() {
        throw new Error("kino.html.select only exists inside Kino (it uses Jsoup): test it by installing the plugin in the app");
      },
    }),
    storage: Object.freeze({
      get: (key) => {
        purgeExpiredStorage();
        const k = String(key);
        return Object.prototype.hasOwnProperty.call(storage, k) ? storageEntryValue(storage[k]) : null;
      },
      set: (key, v, options) => {
        const k = String(key), value = String(v);
        let expiresAt;
        if (options !== null && typeof options === "object" && options.ttlMs !== undefined && options.ttlMs !== null) {
          const ttlMs = options.ttlMs;
          if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > contract.storage.maxTtlMs) {
            throw kinoError("invalid_request", `kino.storage.set: ttlMs must be a whole number above 0 and up to ${contract.storage.maxTtlMs} ms (30 days)`);
          }
          expiresAt = Date.now() + ttlMs;
        }
        purgeExpiredStorage();
        // apiVersion 13, capability "storageLarge": the app's larger quota (PluginStorage, one file per value there), else
        // the 256 KB one. The large total counts every key and value in UTF-8, as the app's index does.
        if (storageLarge()) {
          const st = contract.storage;
          if (k.length > st.largeMaxKeyChars) throw kinoError("invalid_request", `kino.storage.set: with storageLarge a key is at most ${st.largeMaxKeyChars} characters`);
          if (Buffer.byteLength(value) > st.largeMaxValueBytes) throw kinoError("too_large", `plugin storage full (${kb(st.largeMaxValueBytes)} per value)`);
          const others = Object.keys(storage).filter((x) => x !== k);
          if (others.length >= st.largeMaxKeys) throw kinoError("too_large", `plugin storage full (${st.largeMaxKeys} keys)`);
          const total = others.reduce((sum, x) => sum + Buffer.byteLength(x) + Buffer.byteLength(storageEntryValue(storage[x])), 0);
          if (total + Buffer.byteLength(k) + Buffer.byteLength(value) > st.largeMaxTotalBytes) throw kinoError("too_large", `plugin storage full (${kb(st.largeMaxTotalBytes)})`);
          storage[k] = expiresAt === undefined ? value : { v: value, e: expiresAt };
        } else {
          const previous = storage[k];
          storage[k] = expiresAt === undefined ? value : { v: value, e: expiresAt };
          if (Buffer.byteLength(JSON.stringify(storage)) > contract.storage.maxTotalBytes) {
            if (previous === undefined) delete storage[k]; else storage[k] = previous;
            throw kinoError("too_large", `plugin storage full (${kb(contract.storage.maxTotalBytes)})`);
          }
        }
        saveJson(storageFile, storage);
      },
      remove: (key) => { purgeExpiredStorage(); delete storage[String(key)]; saveJson(storageFile, storage); },
      keys: () => { purgeExpiredStorage(); return Object.keys(storage); },
    }),
    config: Object.freeze({
      get: (key) => values[String(key)],
      all: () => ({ ...values }),
    }),
    // apiVersion 13, capability "socket": undefined without it, like the app.
    ...(wsApi ? { ws: wsApi } : {}),
    // apiVersion 13, capability "catalog": undefined without it, like the app.
    ...(catalogApi ? { catalog: catalogApi } : {}),
    // apiVersion 13, capability "qrScan": undefined without it, like the app.
    ...(qrApi ? { qr: qrApi } : {}),
    // apiVersion 37: undefined below it, like the app.
    ...(themeApi ? { theme: themeApi } : {}),
    // apiVersion 20, manifest "visualBrowser": undefined without it, like the app.
    ...(visualBrowserApi ? { visualBrowser: visualBrowserApi } : {}),
    // apiVersion 41, a screen.web page: undefined without one, like the app.
    ...(webApi ? { web: webApi } : {}),
    cookies: Object.freeze({
      get(url, name) {
        let u;
        try { u = new URL(String(url)); gate(u, null); } catch { return null; }
        const c = cookieJar.filter((x) => cookieMatches(x, u) && x.name === String(name)).pop();
        return c ? redact(c.value) : null;
      },
      clear() { cookieJar.length = 0; saveJson(cookiesFile, cookieJar); },
    }),
    crypto,
    rank: Object.freeze({ shortQuery, sortBySimilarity, filterRelevant }),
    async sleep(ms) {
      await null;
      if (!Number.isInteger(ms) || ms < 0 || ms > contract.sleep.maxMs) throw kinoError("invalid_request", `kino.sleep takes 0 to ${contract.sleep.maxMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    // apiVersion 4: a marker for a secret the manifest's `secrets` declares (spec §5). A name is at
    // most 32 characters, so cutting to 64 before the lookup can never turn an undeclared name into
    // a declared one -- the same cut the app's prelude applies.
    secret(name) {
      const s = String(name).slice(0, 64);
      const m = pluginSecrets && pluginSecrets.marker(s);
      if (!m) throw kinoError("not_allowed", "this plugin doesn't declare the secret " + s.slice(0, 40));
      return m;
    },
    error: (code, message, options) => kinoError(code, message, options),
    log: kinoLog,
    // Kino 0.9.53 (no new apiVersion): ask Kino about a title, and TMDB with no key in the plugin (Kino's, else the person's).
    // byTitle: true is Kino 0.9.55's feature flag (contract.additiveFromApp["kino.meta.byTitle"]).
    meta: manifest.apiVersion >= contract.kinoMeta.byTitle.apiVersion ? Object.assign(meta, { byTitle: true }) : meta,
    tmdb,
    // Kino 0.9.84 (no new apiVersion, contract.kinoImage): a small picture from an address, Kino's work in the app.
    image: Object.freeze({ thumbnail: imageThumbnail }),
    // Kino 0.9.71 (apiVersion 11, capability "nuvio"): the scrapers of the Nuvio repositories the manifest names. Feature-detect
    // it: typeof kino.nuvio === "object".
    nuvio: nuvioApi,
    // apiVersion 14 (contract.kinoLibrary): what the person watched and saved, read-only, with the "library" capability approved.
    // Present on every apiVersion 14 kino, like the app's: feature-detect with typeof kino.library === "object". A plugin of an
    // older apiVersion that adds the library through an enhancement runs on such a Kino too (featureApiVersion).
    ...(featureApiVersion(manifest) >= LB.apiVersion ? { library: libraryApi } : {}),
    // apiVersion 14 (contract.kinoRoom): present on every apiVersion 14 kino, like the app's (typeof kino.room === "object").
    ...(featureApiVersion(manifest) >= contract.kinoRoom.apiVersion ? { room: roomApi } : {}),
    // apiVersion 14 (contract.kinoAi): present on every apiVersion 14 kino, like the app's (typeof kino.ai === "object"); an ask
    // never throws: { ok: true, text, model } or { ok: false, error, message }.
    ...(featureApiVersion(manifest) >= contract.kinoAi.apiVersion ? { ai: aiApi } : {}),
    // apiVersion 15 (contract.kinoIdentity): present on every apiVersion 15 kino, like the app's (typeof kino.identity === "object").
    ...(featureApiVersion(manifest) >= contract.kinoIdentity.apiVersion ? { identity: identityApi } : {}),
    // apiVersion 28 (contract.kinoVault): present on every apiVersion 28 kino (typeof kino.vault === "object").
    ...(featureApiVersion(manifest) >= contract.kinoVault.apiVersion ? { vault: vaultApi } : {}),
    // apiVersion 31 (contract.kinoManage): present on every apiVersion 31 kino (typeof kino.manage === "object").
    ...(featureApiVersion(manifest) >= contract.kinoManage.apiVersion ? { manage: manageApi } : {}),
    // apiVersion 32 (contract.kinoQueue): present on every apiVersion 32 kino, like vault (typeof kino.player === "object").
    ...(featureApiVersion(manifest) >= QQ.apiVersion ? { player: playerApi } : {}),
    // apiVersion 15 (contract.kinoNotifications): present on every apiVersion 15 kino (typeof kino.notifications === "object").
    ...(featureApiVersion(manifest) >= contract.kinoNotifications.apiVersion ? { notifications: Object.freeze({ post: notificationsApi.post, clear: notificationsApi.clear }) } : {}),
    // apiVersion 16 (contract.kinoCoins): present on every apiVersion 16 kino (typeof kino.coins === "object").
    ...(featureApiVersion(manifest) >= contract.kinoCoins.apiVersion ? { coins: Object.freeze({ balance: coinsApi.balance, give: coinsApi.give }) } : {}),
    // apiVersion 21 (contract.files): present on every apiVersion 21 kino that declares the capability (typeof kino.files === "object").
    ...(featureApiVersion(manifest) >= contract.files.apiVersion && filesApi ? { files: filesApi } : {}),
    // apiVersion 22 (contract.kinoProgress): present on every apiVersion 22 kino that declares the capability (typeof kino.progress === "object").
    ...(featureApiVersion(manifest) >= contract.kinoProgress.apiVersion && progressApi ? { progress: progressApi } : {}),
    // apiVersion 14 (contract.kinoShared, Task 8q-2): one simulated device's store ([shared], createSharedDevices().phone or
    // .tv; a fresh one when none is given). Present on every apiVersion 14 kino, like the app's (typeof kino.shared === "object").
    ...(featureApiVersion(manifest) >= contract.kinoShared.apiVersion ? { shared: kitSharedApi(manifest, shared ?? createSharedStore({ now }), { now }) } : {}),
    // apiVersion 20 (contract.protocol): kino.plugins.call(alias, call, arg) answered through [protocol] (createProtocolCaller, the
    // provider folders of run.mjs --provider); without one every call rejects provider_missing, as when the person has not
    // installed the provider. Present on every apiVersion 20 kino (typeof kino.plugins === "object").
    ...(featureApiVersion(manifest) >= contract.protocol.apiVersion ? {
      plugins: Object.freeze({
        async call(alias, call, arg) {
          await null;
          if (typeof alias !== "string" || typeof call !== "string") throw protocolError("bad_input", "kino.plugins.call takes (alias, call, arg) with alias and call strings");
          let text;
          try { text = JSON.stringify(arg === undefined ? null : arg); } catch { throw protocolError("bad_input", "kino.plugins.call: the argument cannot be turned into JSON"); }
          // UTF-8 bytes, as the app counts them (KinoServices.pluginsCall).
          if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > contract.protocol.call.maxPayloadBytes) throw protocolError("bad_input", "kino.plugins.call: the argument is too large");
          if (!protocol) throw protocolError("provider_missing", "no provider given to the kit: run with --provider <folder>");
          return protocol.call(alias, call, JSON.parse(text));
        },
        // apiVersion 31 (contract.protocol.callAll): every provider an author entry covers (the --provider folders of that owner).
        ...(featureApiVersion(manifest) >= contract.protocol.callAll.apiVersion ? {
          async callAll(alias, call, arg, opts) {
            await null;
            if (typeof alias !== "string" || typeof call !== "string") throw protocolError("bad_input", "kino.plugins.callAll takes (alias, call, arg, opts) with alias and call strings");
            if (opts !== undefined && opts !== null && (typeof opts !== "object" || Array.isArray(opts))) throw protocolError("bad_input", "kino.plugins.callAll: opts must be an object");
            const only = opts?.only ?? null;
            if (only !== null && (!Array.isArray(only) || only.some((r) => typeof r !== "string"))) throw protocolError("bad_input", "kino.plugins.callAll: opts.only must be a list of owner/name");
            let text;
            try { text = JSON.stringify(arg === undefined ? null : arg); } catch { throw protocolError("bad_input", "kino.plugins.callAll: the argument cannot be turned into JSON"); }
            if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > contract.protocol.call.maxPayloadBytes) throw protocolError("bad_input", "kino.plugins.callAll: the argument is too large");
            if (!protocol) return [];
            return protocol.callAll(alias, call, JSON.parse(text), only);
          },
          async providers(alias) {
            await null;
            if (typeof alias !== "string") throw protocolError("bad_input", "kino.plugins.providers takes (alias) with alias a string");
            return protocol ? protocol.providers(alias) : [];
          },
        } : {}),
        // apiVersion 30 (contract.protocol.setup): ask Kino to set up another plugin / where that stands (Kino answers
        // contract.protocol.setup.statusFields: { ready, running, progress?, label? }). The kit installs no other plugin, so after
        // the app's order (the repo is checked first: bad_request) every target is not_installed.
        ...(featureApiVersion(manifest) >= contract.protocol.setup.apiVersion ? {
          async setup(repo, inputs) {
            await null;
            if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw protocolError("bad_request", "kino.plugins.setup takes the target's repository (owner/name)");
            if (inputs !== undefined && (inputs === null || typeof inputs !== "object" || Array.isArray(inputs))) throw protocolError("bad_request", "kino.plugins.setup: inputs is an object");
            throw protocolError("not_installed", `kino.plugins.setup: ${repo} is not installed (the Node kit installs no other plugin)`);
          },
          async setupStatus(repo) {
            await null;
            if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw protocolError("bad_request", "kino.plugins.setupStatus takes the target's repository (owner/name)");
            throw protocolError("not_installed", `kino.plugins.setupStatus: ${repo} is not installed (the Node kit installs no other plugin)`);
          },
        } : {}),
      }),
    } : {}),
    // apiVersion 17: whether Kino's own row of a job is on ([jobsOn], the kit's stand-in for it), in a screen's call only.
    ...(featureApiVersion(manifest) >= contract.kinoJobs.manifest.enableJobApiVersion ? {
      jobOn(jobId) {
        if (typeof jobId !== "string" || jobId.length < 1) throw kinoError("bad_request", "kino.jobOn: a job id is a string");
        if (callFunction !== null && callFunction !== "screen" && callFunction !== "screenEvent") throw kinoError("not_allowed", "kino.jobOn only answers inside the plugin's screen, in Kino");
        return jobsOn.includes(jobId);
      },
    } : {}),
    // apiVersion 6: the app opens a hidden WebView; Node has none, so the kit answers as a device without one would.
    // A plugin's resolve should already fall back (another server, a plain kino.fetch path) on this code.
    // kino.browser.page ("browser": "pages", apiVersion 6) answers the same: a plugin keeps a plain kino.fetch path for it too.
    ...(contract.apiVersion >= contract.browser.apiVersion ? {
      browser: Object.freeze({
        // Kino 0.9.54's capture options are here (contract.additiveFromApp["kino.browser.captureAll"]): feature-detect them.
        captureAll: true,
        // The app's order: the request is checked first (invalid_request, as its prelude and PluginBrowser.parseRequest
        // do), and only then is there no browser.
        async capture(url, opts) {
          await null;
          browserCaptureOptions(opts);
          throw kinoError("browser_unavailable", "the Node kit has no browser: kino.browser.capture only works in the app");
        },
        ...(contract.apiVersion >= contract.browser.page.apiVersion ? {
          // The app's order: the request is checked first (invalid_request, as its prelude does), then the manifest's
          // approval (a plugin without "browser": "pages" gets not_allowed, as the app's PluginBrowser answers), and
          // only then is there no browser.
          async page(url, opts) {
            await null;
            const o = opts === undefined || opts === null ? {} : opts;
            const P = contract.browser.page;
            if (o.timeoutMs !== undefined && (!Number.isInteger(o.timeoutMs) || o.timeoutMs < 1 || o.timeoutMs > P.maxTimeoutMs)) {
              throw kinoError("invalid_request", `timeoutMs takes 1 to ${P.maxTimeoutMs} ms`);
            }
            if (o.waitFor !== undefined && o.waitFor !== null) {
              const isRx = Object.prototype.toString.call(o.waitFor) === "[object RegExp]";
              const w = isRx ? o.waitFor.source : String(o.waitFor);
              const flags = isRx ? o.waitFor.flags.replace(/[^ms]/g, "") : "";
              if (w.length < 1 || w.length > P.maxWaitForChars) throw kinoError("invalid_request", `waitFor must be 1 to ${P.maxWaitForChars} characters`);
              try { new RegExp(w, "i" + flags); } catch { throw kinoError("invalid_request", "waitFor is not a valid regular expression"); }
            }
            const pages = manifest && (manifest.browserPages === true || (manifest.browserPages === undefined && manifest.browser === contract.manifest.browser.pagesValue));
            if (!pages) throw kinoError("not_allowed", `this plugin lacks permission to read pages ("browser": "${contract.manifest.browser.pagesValue}")`);
            throw kinoError("browser_unavailable", "the Node kit has no browser: kino.browser.page only works in the app");
          },
        } : {}),
      }),
    } : {}),
  });

  return {
    kino,
    servers: servers.map((s) => s.toString()),
    // apiVersion 32: the fake music queue a plugin's test drives (seed, press, next, askUpNext...; see contract.kinoQueue).
    queue: queueDriver,
    resetBudget: () => { requests = 0; },
    saveTape: () => { if (record && tape) saveJson(record, tape); },
    /**
     * A screen answer's `config`, already checked (screen.mjs checkScreenAnswer with the manifest's settings): written into
     * the kit's settings, so a later `kino.config.get/all` of this run reads it, as the app's would. `null` empties a setting
     * (its default again). Only the types a screen may write (never a url; a password since the screen asks); a list that would gain an address the
     * kit's settings do not hold is not written, as in the app. Returns the app's line for each key it does not write.
     */
    writeConfig: (changes) => {
      const notWritten = [];
      for (const [k, v] of Object.entries(changes || {})) {
        const s = (manifest.settings || []).find((x) => x.key === k);
        if (!s || !contract.manifest.screen.configTypes.includes(s.type)) { notWritten.push(`screen: setting "${k.slice(0, 40)}" cannot be written from a screen, not written`); continue; }
        if (s.type === "list" && !keepsAddresses(s, v, values[k])) { notWritten.push(`screen: setting "${k}" would gain an address the person did not type, not written`); continue; }
        const d = v === null || v === undefined ? defaultOf(s) : v;
        if (d === undefined || d === "") delete values[k]; else values[k] = d;
      }
      return notWritten;
    },
  };
}

/**
 * The app's signing lane (SigningLaneHost + prelude.js): sign() gets kino.crypto, kino.secret,
 * kino.config, kino.html and kino.log, never the network, storage, cookies, sleep, kino.meta, kino.tmdb or kino.nuvio. The refusals
 * are the app's: fetch rejects with host_not_allowed, the rest with not_allowed.
 */
export function signingLane(kino) {
  const why = (api) => kinoError("not_allowed", `sign() can't use ${api}: whatever you need must come in signContext`);
  const refused = (api) => () => { throw why(api); };
  const methods = (names, api) => Object.freeze(Object.fromEntries(names.map((n) => [n, refused(api)])));
  // The app's lane host is no catalog or QR host: sign() has no kino.catalog and no kino.qr at all.
  const { catalog: _noCatalog, qr: _noQr, visualBrowser: _noVisualBrowser, progress: _noProgress, web: _noWeb, ...laneKino } = kino;
  return Object.freeze({
    ...laneKino,
    fetch: async () => { throw kinoError("host_not_allowed", "sign can't use the network"); },
    storage: methods(["get", "set", "remove", "keys"], "kino.storage"),
    cookies: methods(["get", "clear"], "kino.cookies"),
    ws: Object.freeze({ open: async () => { throw why("kino.ws"); } }),
    sleep: async () => { throw why("kino.sleep"); },
    meta: async () => { throw why("kino.meta"); },
    tmdb: async () => { throw why("kino.tmdb"); },
    image: Object.freeze({ thumbnail: async () => { throw why("kino.image"); } }),
    haptics: Object.freeze({ available: false, vibrate: async () => { throw why("kino.haptics"); } }),
    nuvio: Object.freeze({ available: async () => { throw why("kino.nuvio"); }, use: async () => { throw why("kino.nuvio"); }, scrapers: async () => { throw why("kino.nuvio"); }, streams: async () => { throw why("kino.nuvio"); } }),
    ...(kino.library ? { library: Object.freeze({ watched: async () => { throw why("kino.library"); }, saved: async () => { throw why("kino.library"); }, ...(kino.library.stats ? { stats: async () => { throw why("kino.library"); } } : {}) }) } : {}),
    ...(kino.room ? { room: Object.freeze(Object.fromEntries(contract.kinoRoom.functions.map((n) => [n, async () => { throw why("kino.room"); }]))) } : {}),
    // kino.ai.ask never throws: the lane answers its refusal as data (prelude.js).
    ...(kino.ai ? { ai: Object.freeze({ ask: async () => Object.freeze({ ok: false, error: "refused", message: "sign() can't use kino.ai: whatever you need must come in signContext" }) }) } : {}),
    ...(kino.identity ? { identity: Object.freeze({ telegram: async () => { throw why("kino.identity"); } }) } : {}),
    ...(kino.notifications ? { notifications: Object.freeze({ post: async () => { throw why("kino.notifications"); }, clear: async () => { throw why("kino.notifications"); } }) } : {}),
    ...(kino.coins ? { coins: Object.freeze({ balance: async () => { throw why("kino.coins"); }, give: async () => { throw why("kino.coins"); } }) } : {}),
    ...(kino.shared ? { shared: Object.freeze({ get: refused("kino.shared"), set: refused("kino.shared") }) } : {}),
    ...(kino.jobOn ? { jobOn: refused("kino.jobOn") } : {}),
    ...(kino.plugins ? { plugins: Object.freeze({ call: async () => { throw why("kino.plugins"); }, ...(kino.plugins.setup ? { setup: async () => { throw why("kino.plugins"); }, setupStatus: async () => { throw why("kino.plugins"); } } : {}) }) } : {}),
    ...(kino.browser ? { browser: Object.freeze({ captureAll: true, capture: async () => { throw why("kino.browser"); }, ...(kino.browser.page ? { page: async () => { throw why("kino.browser"); } } : {}) }) } : {}),
  });
}

/**
 * `kino.browser.capture`'s options, checked as the app checks them (its prelude, then PluginBrowser.parseRequest):
 * throws invalid_request for what the app refuses. Kino 0.9.54 added captureAll, alsoMatch, waitForCookie and
 * returnCookiesOnTimeout (contract.browser.captureAll).
 */
export function browserCaptureOptions(opts) {
  const o = opts === undefined || opts === null ? {} : opts;
  const B = contract.browser;
  const C = B.captureAll;
  if (o.timeoutMs !== undefined && (!Number.isInteger(o.timeoutMs) || o.timeoutMs < 1 || o.timeoutMs > B.maxTimeoutMs)) {
    throw kinoError("invalid_request", `timeoutMs takes 1 to ${B.maxTimeoutMs} ms`);
  }
  // Length and type only, like the app's prelude: the app compiles patterns as Java regexes (IGNORE_CASE, `(?-i)`, `(?i)`
  // and other syntax JavaScript refuses), so a JS RegExp compile here would refuse patterns the app accepts.
  const pattern = (p, what) => {
    const t = Object.prototype.toString.call(p) === "[object RegExp]" ? p.source : String(p);
    if (t.length < 1 || t.length > B.maxMatchChars) throw kinoError("invalid_request", `${what} must be 1 to ${B.maxMatchChars} characters`);
    return t;
  };
  const match = o.match === undefined || o.match === null ? null : pattern(String(o.match), "match");
  const flag = (name) => {
    const v = o[name];
    if (v === undefined || v === null) return false;
    if (v !== true && v !== false) throw kinoError("invalid_request", `${name} must be true or false`);
    return v;
  };
  const captureAll = flag("captureAll");
  flag("returnCookiesOnTimeout");
  if (o.alsoMatch !== undefined && o.alsoMatch !== null) {
    if (!captureAll) throw kinoError("invalid_request", "alsoMatch only works with captureAll");
    if (!Array.isArray(o.alsoMatch) || o.alsoMatch.length < 1 || o.alsoMatch.length > C.maxAlsoMatch) {
      throw kinoError("invalid_request", `alsoMatch takes 1 to ${C.maxAlsoMatch} expressions`);
    }
    o.alsoMatch.forEach((p) => pattern(p, "each alsoMatch"));
  }
  let cookie = null;
  if (o.waitForCookie !== undefined && o.waitForCookie !== null) {
    cookie = String(o.waitForCookie);
    if (!new RegExp(C.waitForCookiePattern).test(cookie)) throw kinoError("invalid_request", "waitForCookie must be a cookie name");
  }
  if (captureAll && match === null && cookie !== null) throw kinoError("invalid_request", "captureAll needs match when waitForCookie is used");
}

// --- kino.catalog (apiVersion 13): the app's PluginCatalogDb, in memory --------------------------------------------------
// Same validation order, messages, normalisation, matching and ordering as the app (pinned by the shared vectors in
// docs/plugins/catalog-vectors.json, which the app's PluginCatalogTest runs too). Two differences, both documented: the
// catalog lives in memory for one createKino (the app keeps a SQLite file), and maxDbBytes is checked against an estimate
// of the file size (the app measures SQLite's used pages).
const CAT = contract.catalog;
const CATALOG_DAMAGED = "kino.catalog: the catalog file was damaged and has been reset to empty; rebuild it";
// JavaScript's \s, written out so the app's Kotlin regex can be the very same class.
// Control characters other than whitespace (NUL, escape, C1): dropped from what is searched, as the app does.
const CATALOG_CONTROLS = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]+/g;
const CATALOG_SPACES = /[\t\n\u000B\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+/;

/** A title as the catalog searches it: lower-cased, then NFD without combining marks ("Película" -> "pelicula"). */
export function catalogNorm(s) {
  return String(s).toLowerCase().normalize("NFD").replace(/\p{Mn}+/gu, "").replace(CATALOG_CONTROLS, "");
}

/** A query's tokens: normalised like a title, split on whitespace, each once. */
export function catalogTokens(q) {
  return [...new Set(catalogNorm(q).split(CATALOG_SPACES).filter((t) => t.length > 0))];
}

/** SQLite's BINARY order over UTF-8 text is code-point order (not JavaScript's UTF-16 order). */
function cmpCodePoints(a, b) {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

const nonFinite = (v) => typeof v === "number" && !Number.isFinite(v);
const cmpNum = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const wholeNumber = (v) => typeof v === "number" && Number.isInteger(v);

/**
 * One plugin's catalog. [large] is the manifest's "catalogLarge": true: contract.catalog.large's maxItems and maxDbBytes, and an
 * upsert batch is refused with limit while [freeBytes] (a number, or a function answering one; default: the free space of the
 * kit's working folder, like the app's StatFs of the catalog's folder) is under contract.catalog.large.minFreeBytes.
 */
export function newCatalogState(maxDbBytes = undefined, { large = false, freeBytes = undefined } = {}) {
  return {
    rows: new Map(), bytes: 0,
    maxDbBytes: maxDbBytes ?? (large ? CAT.large.maxDbBytes : CAT.maxDbBytes),
    maxItems: large ? CAT.large.maxItems : CAT.maxItems,
    large, freeBytes,
  };
}

/** The free bytes the large catalog's guard reads: the state's own (a test's), else the kit folder's filesystem. */
function catalogFreeBytes(state) {
  const f = state.freeBytes;
  if (typeof f === "function") return f();
  if (typeof f === "number") return f;
  try { const s = nodeFs.statfsSync(process.cwd()); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

// An estimate of what a row costs in the app's SQLite file: the row (id, title, norm, sort, data) plus its two indexes.
function catalogRowBytes(r) {
  return Buffer.byteLength(r.id) * 3 + Buffer.byteLength(r.title) * 2 + Buffer.byteLength(r.norm) * 2 + (r.data === null ? 0 : Buffer.byteLength(r.data)) + 40;
}

class CatalogRefusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuse = (code, message) => { throw new CatalogRefusal(code, message); };

function catalogItem(i, raw) {
  if (!isPlainObject(raw)) refuse("invalid_request", `kino.catalog.upsert: item ${i} must be an object`);
  const id = raw.id;
  if (typeof id !== "string" || id.length === 0) refuse("invalid_request", `kino.catalog.upsert: item ${i} needs an id, a string of 1 to ${CAT.maxIdChars} characters`);
  if (id.length > CAT.maxIdChars) refuse("too_large", `kino.catalog.upsert: item ${i} id is over ${CAT.maxIdChars} characters (maxIdChars)`);
  const title = raw.title;
  if (typeof title !== "string") refuse("invalid_request", `kino.catalog.upsert: item ${i} needs a title, a string of at most ${CAT.maxTitleChars} characters`);
  if (title.length > CAT.maxTitleChars) refuse("too_large", `kino.catalog.upsert: item ${i} title is over ${CAT.maxTitleChars} characters (maxTitleChars)`);
  let sort = 0;
  if (raw.sort !== undefined && raw.sort !== null) {
    if (!wholeNumber(raw.sort) || !Number.isSafeInteger(raw.sort)) refuse("invalid_request", `kino.catalog.upsert: item ${i} sort must be a whole number`);
    sort = raw.sort;
  }
  let data = null;
  if (raw.data !== undefined && raw.data !== null) {
    const d = raw.data;
    if (typeof d !== "string") refuse("invalid_request", `kino.catalog.upsert: item ${i} data must be an object`);
    if (Buffer.byteLength(d) > CAT.maxDataBytes) refuse("too_large", `kino.catalog.upsert: item ${i} data is over ${CAT.maxDataBytes} bytes as JSON (maxDataBytes)`);
    let ok = d.length >= 2 && d[0] === "{" && d[d.length - 1] === "}";
    if (ok) { try { ok = isPlainObject(JSON.parse(d)); } catch { ok = false; } }
    if (!ok) refuse("invalid_request", `kino.catalog.upsert: item ${i} data must be an object`);
    data = d;
  }
  return { id, title, norm: catalogNorm(title), sort, data };
}

function catalogIdsOf(op, args) {
  const raw = args.ids;
  if (!Array.isArray(raw)) refuse("invalid_request", `kino.catalog.${op} takes an array of ids`);
  if (raw.length > CAT.maxUpsertBatch) refuse("too_large", `kino.catalog.${op}: at most ${CAT.maxUpsertBatch} ids per call (maxUpsertBatch)`);
  raw.forEach((id, i) => { if (typeof id !== "string") refuse("invalid_request", `kino.catalog.${op}: id ${i} must be a string`); });
  return [...new Set(raw)];
}

const catalogRowOut = (r) => ({ id: r.id, title: r.title, sort: r.sort, data: r.data });

function catalogOp(state, op, args) {
  switch (op) {
    case "upsert": {
      if (!Array.isArray(args.items)) refuse("invalid_request", "kino.catalog.upsert takes an array of items");
      if (args.items.length > CAT.maxUpsertBatch) refuse("too_large", `kino.catalog.upsert: at most ${CAT.maxUpsertBatch} items per call (maxUpsertBatch)`);
      const items = args.items.map((raw, i) => catalogItem(i, raw));
      // "catalogLarge": once per batch, before anything is written (the app's one StatFs per upsert).
      if (state.large && items.length > 0 && catalogFreeBytes(state) < CAT.large.minFreeBytes) refuse("limit", CAT.large.lowSpaceMessage);
      // All or nothing, like the app's transaction: the totals are computed before anything is written.
      const after = new Map();
      for (const it of items) after.set(it.id, it);
      let count = state.rows.size, bytes = state.bytes;
      for (const [id, it] of after) {
        const old = state.rows.get(id);
        if (old) bytes -= catalogRowBytes(old); else count++;
        bytes += catalogRowBytes(it);
      }
      const maxItems = state.maxItems ?? CAT.maxItems;
      if (count > maxItems) refuse("limit", `kino.catalog.upsert: the catalog is full (maxItems ${maxItems})`);
      if (bytes > state.maxDbBytes) refuse("limit", `kino.catalog.upsert: the catalog file is full (maxDbBytes ${state.maxDbBytes % 1048576 === 0 ? `${state.maxDbBytes / 1048576} MiB` : `${state.maxDbBytes} bytes`})`);
      for (const [id, it] of after) state.rows.set(id, it);
      state.bytes = bytes;
      return { count: items.length };
    }
    case "search": {
      let q = "";
      if (args.q !== undefined && args.q !== null) {
        if (typeof args.q !== "string") refuse("invalid_request", "kino.catalog.search: q must be a string");
        q = args.q;
      }
      if (q.length > CAT.maxQueryChars) refuse("too_large", `kino.catalog.search: q is over ${CAT.maxQueryChars} characters (maxQueryChars)`);
      let limit = CAT.defaultSearchLimit;
      if (args.limit !== undefined && args.limit !== null) {
        if (!wholeNumber(args.limit) || args.limit < 1) refuse("invalid_request", `kino.catalog.search: limit must be a whole number from 1 to ${CAT.maxSearchLimit}`);
        limit = args.limit;
      }
      if (limit > CAT.maxSearchLimit) refuse("too_large", `kino.catalog.search: limit is over ${CAT.maxSearchLimit} (maxSearchLimit)`);
      let offset = 0;
      if (args.offset !== undefined && args.offset !== null) {
        if (!wholeNumber(args.offset) || args.offset < 0) refuse("invalid_request", `kino.catalog.search: offset must be a whole number from 0 to ${CAT.maxOffset}`);
        offset = args.offset;
      }
      if (offset > CAT.maxOffset) refuse("too_large", `kino.catalog.search: offset is over ${CAT.maxOffset} (maxOffset)`);
      let order = CAT.orders[0];
      if (args.order !== undefined && args.order !== null) {
        if (typeof args.order !== "string" || !CAT.orders.includes(args.order)) refuse("invalid_request", 'kino.catalog.search: order must be "newest", "oldest" or "title"');
        order = args.order;
      }
      const tokens = catalogTokens(q);
      const hits = [...state.rows.values()].filter((r) => tokens.every((t) => r.norm.includes(t)));
      const byId = (a, b) => cmpCodePoints(a.id, b.id);
      const sorters = {
        newest: (a, b) => cmpNum(b.sort, a.sort) || byId(a, b),
        oldest: (a, b) => cmpNum(a.sort, b.sort) || byId(a, b),
        title: (a, b) => cmpCodePoints(a.norm, b.norm) || cmpCodePoints(a.title, b.title) || byId(a, b),
      };
      hits.sort(sorters[order]);
      return { items: hits.slice(offset, offset + limit).map(catalogRowOut), total: hits.length };
    }
    case "get": {
      const ids = catalogIdsOf("get", args);
      return { items: ids.filter((id) => state.rows.has(id)).map((id) => catalogRowOut(state.rows.get(id))) };
    }
    case "remove": {
      const ids = catalogIdsOf("remove", args);
      let count = 0;
      for (const id of ids) {
        const old = state.rows.get(id);
        if (old) { state.rows.delete(id); state.bytes -= catalogRowBytes(old); count++; }
      }
      return { count };
    }
    case "clear":
      state.rows.clear();
      state.bytes = 0;
      state.generation = (state.generation ?? 0) + 1;
      state.cancelImports?.();
      return {};
    case "count":
      return { count: state.rows.size };
    default:
      return refuse("invalid_request", "kino.catalog: unknown operation");
  }
}

/**
 * One catalog operation as the app's PluginCatalogDb.answer takes it: [op] and its arguments as the prelude sends them
 * (JSON text). Answers JSON text; a refusal is {"error":{code,message}}, never thrown.
 */
export function catalogAnswer(state, op, argsJson) {
  try {
    let args;
    try { args = JSON.parse(argsJson); } catch { args = undefined; }
    if (!isPlainObject(args)) refuse("invalid_request", "kino.catalog: invalid request");
    return JSON.stringify(catalogOp(state, op, args));
  } catch (e) {
    if (e instanceof CatalogRefusal) return JSON.stringify({ error: { code: e.code, message: e.message } });
    throw e;
  }
}

/**
 * `kino.catalog.importFile`, as the app's CatalogImports: download, sha256, AES-256-GCM (tag = last 16 bytes), gunzip, parse the
 * v1 file and write it all-or-nothing, in the background of the Node process. [host]: { download(url) -> Buffer, openKey(key,
 * encoding) -> { plain, encoding }, now }. Errors and messages never carry the key or the file's contents.
 */
function catalogImports(state, host) {
  const IMP = { file: CAT.importMaxFileBytes, encrypted: CAT.importMaxEncryptedBytes, inflated: CAT.importMaxInflatedBytes, summary: CAT.importMaxSummaryBytes, keep: CAT.importStatusKeepMs };
  const jobs = new Map();
  const now = host.now ?? Date.now;
  const fail = (code, message) => { throw new CatalogRefusal(code, message); };
  const purge = () => { for (const [id, j] of jobs) if (j.ended && j.finishedAt != null && now() - j.finishedAt >= IMP.keep) jobs.delete(id); };
  const running = () => [...jobs.values()].some((j) => j.status.state === "running" || !j.ended);
  state.cancelImports = () => {
    for (const j of jobs.values()) if (j.status.state === "running") { j.cancelled = true; j.status = { state: "failed", error: { code: "cancelled", message: "the import was cancelled" } }; j.finishedAt = now(); }
  };
  async function run(j, o) {
    const phase = (name, extra = {}) => { if (j.cancelled) fail("cancelled", "the import was cancelled"); j.status = { state: "running", phase: name, ...extra }; };
    try {
      const gen = state.generation ?? 0;
      phase("download");
      let bytes;
      try { bytes = await host.download(o.url); } catch (e) {
        if (e instanceof CatalogRefusal) throw e;
        fail(e && e.code === "too_large" ? "too_large" : "network", String((e && e.message) || "network error").slice(0, 200));
      }
      if (bytes.length > IMP.file) fail("too_large", "the file is over 32 MiB");
      if (o.decrypt && bytes.length > IMP.encrypted) fail("too_large", "an encrypted file is over 16 MiB");
      phase("download", { bytes: bytes.length });
      phase("verify");
      if (createHash("sha256").update(bytes).digest("hex") !== o.sha256.toLowerCase()) fail("bad_hash", "the file's sha256 does not match");
      if (o.decrypt) {
        phase("decrypt");
        const d = o.decrypt;
        if (d.alg !== "aes-256-gcm") fail("bad_format", "unsupported cipher");
        const { plain, encoding } = host.openKey(d.key, d.keyEncoding);
        const key = decodeCipherKey(plain, encoding);
        if (!key || key.length !== 32) fail("bad_format", "the key must be 32 bytes");
        const iv = Buffer.from(d.iv, d.ivEncoding ?? "hex");
        if (iv.length === 0) fail("bad_format", "the iv is invalid");
        if (bytes.length < 16) fail("decrypt_failed", "the file is missing its tag");
        try {
          const c = createDecipheriv("aes-256-gcm", key, iv);
          c.setAuthTag(bytes.subarray(bytes.length - 16));
          bytes = Buffer.concat([c.update(bytes.subarray(0, bytes.length - 16)), c.final()]);
        } catch { fail("decrypt_failed", "could not decrypt: wrong key, iv or data"); }
      }
      if (o.gzip) {
        phase("inflate");
        try { bytes = gunzipSync(bytes, { maxOutputLength: IMP.inflated }); } catch (e) {
          fail(e && e.code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "bad_format", e && e.code === "ERR_BUFFER_TOO_LARGE" ? "the inflated file is over 64 MiB" : "the file is not valid gzip");
        }
      }
      phase("write");
      let doc;
      try { doc = JSON.parse(bytes.toString("utf8")); } catch { fail("bad_format", "the file is not valid JSON"); }
      if (!isPlainObject(doc) || doc.v !== 1) fail("bad_format", "v must be 1");
      // As the app: a key that is present must have the right shape (null is not an array), only an absent one defaults.
      const remove = "remove" in doc ? doc.remove : [];
      if (!Array.isArray(remove) || remove.some((id) => typeof id !== "string")) fail("bad_format", "remove must be an array of strings");
      const upsert = "upsert" in doc ? doc.upsert : [];
      if (!Array.isArray(upsert)) fail("bad_format", "upsert is not an array");
      const summaryText = JSON.stringify(doc.summary ?? null);
      if (Buffer.byteLength(summaryText) > IMP.summary) fail("too_large", "summary is over 256 KiB");
      const items = upsert.map((raw, i) => {
        if (!isPlainObject(raw)) fail("bad_format", `item ${i}: must be an object`);
        if (raw.data !== undefined && raw.data !== null && !isPlainObject(raw.data)) fail("bad_format", `item ${i}: data must be an object`);
        try { return { id: raw.id, title: raw.title, sort: raw.sort, data: raw.data == null ? null : JSON.stringify(raw.data) }; } catch { return fail("bad_format", `item ${i}: data is not valid`); }
      });
      items.forEach((it, i) => { try { catalogItem(i, it); } catch (e) { if (e instanceof CatalogRefusal) fail("bad_format", e.message.replace(/^kino\.catalog\.upsert: /, "")); throw e; } });
      if (state.cancelImports && j.cancelled) fail("cancelled", "the import was cancelled");
      if ((state.generation ?? 0) !== gen) fail("cancelled", "the catalog was cleared during the import");
      const before = { rows: new Map(state.rows), bytes: state.bytes };
      try {
        // In batches, as the app's PluginCatalogDb.bulkWrite deletes them (remove.chunked(MAX_UPSERT_BATCH), one transaction):
        // a file may remove any number of ids (published chunks remove thousands); only a plugin's own remove call is capped.
        const ids = [...new Set(remove)];
        let removed = 0;
        for (let i = 0; i < ids.length; i += CAT.maxUpsertBatch) removed += catalogOp(state, "remove", { ids: ids.slice(i, i + CAT.maxUpsertBatch) }).count;
        for (let i = 0; i < items.length; i += CAT.maxUpsertBatch) catalogOp(state, "upsert", { items: items.slice(i, i + CAT.maxUpsertBatch) });
        j.status = { state: "done", result: { upserted: items.length, removed, summary: JSON.parse(summaryText) } };
      } catch (e) {
        state.rows = before.rows; state.bytes = before.bytes;
        if (e instanceof CatalogRefusal) throw new CatalogRefusal(e.code, e.message.replace(/^kino\.catalog\.upsert: /, ""));
        throw e;
      }
    } catch (e) {
      if (!(e instanceof CatalogRefusal)) e = new CatalogRefusal("bad_format", "the file could not be imported");
      if (j.status.state === "running") j.status = { state: "failed", error: { code: e.code, message: e.message } };
    } finally {
      j.ended = true;
      j.finishedAt = j.finishedAt ?? now();
    }
  }
  return {
    start(o) {
      purge();
      if (running()) return { error: { code: "busy", message: "another import of this plugin is running" } };
      const id = randomUUID();
      const j = { status: { state: "running", phase: "download" }, ended: false, cancelled: false, finishedAt: null };
      jobs.set(id, j);
      run(j, o);
      return { job: id };
    },
    status(id) {
      purge();
      const j = jobs.get(id);
      return j ? structuredClone(j.status) : null;
    },
  };
}

/** The app's prelude.js wrapper (kino.catalog), over [state]: the same request building, checks and typed errors. */
function catalogKino(state, host = null) {
  const imports = host ? catalogImports(state, host) : null;
  const call = async (op, args) => {
    await null;
    let text;
    try { text = String(JSON.stringify(args)); } catch { throw kinoError("invalid_request", `kino.catalog.${op}: the request can't be turned into JSON`); }
    if (text.length > CAT.maxRequestChars) throw kinoError("too_large", `kino.catalog.${op}: the request is over ${CAT.maxRequestChars} characters (maxRequestChars)`);
    const r = JSON.parse(catalogAnswer(state, op, text));
    if (r && r.error) throw kinoError(r.error.code, r.error.message);
    return r;
  };
  const dataIn = (d) => {
    if (d === undefined || d === null) return null;
    let t;
    try { t = JSON.stringify(d); } catch { t = undefined; }
    return typeof t === "string" ? t : false;
  };
  const itemsOut = (list) => list.map((it) => ({ id: it.id, title: it.title, sort: it.sort, data: it.data === null || it.data === undefined ? null : JSON.parse(it.data) }));
  const idsIn = async (op, ids) => {
    await null;
    if (!Array.isArray(ids)) throw kinoError("invalid_request", `kino.catalog.${op} takes an array of ids`);
    if (ids.length > CAT.maxUpsertBatch) throw kinoError("too_large", `kino.catalog.${op}: at most ${CAT.maxUpsertBatch} ids per call (maxUpsertBatch)`);
    return [...ids];
  };
  return Object.freeze({
    async upsert(items) {
      await null;
      if (!Array.isArray(items)) throw kinoError("invalid_request", "kino.catalog.upsert takes an array of items");
      if (items.length > CAT.maxUpsertBatch) throw kinoError("too_large", `kino.catalog.upsert: at most ${CAT.maxUpsertBatch} items per call (maxUpsertBatch)`);
      // NaN and Infinity would become null in JSON (the default): refused first, as the app's prelude does.
      items.forEach((it, i) => { if (it !== null && typeof it === "object" && nonFinite(it.sort)) throw kinoError("invalid_request", `kino.catalog.upsert: item ${i} sort must be a whole number`); });
      const out = items.map((it) => (it === null || typeof it !== "object" ? it : { id: it.id, title: it.title, sort: it.sort, data: dataIn(it.data) }));
      const r = await call("upsert", { items: out });
      return { count: r.count };
    },
    async search(options) {
      await null;
      const o = options === undefined || options === null ? {} : options;
      if (typeof o !== "object" || Array.isArray(o)) throw kinoError("invalid_request", "kino.catalog.search takes { q, limit, offset, order }");
      if (nonFinite(o.limit)) throw kinoError("invalid_request", `kino.catalog.search: limit must be a whole number from 1 to ${CAT.maxSearchLimit}`);
      if (nonFinite(o.offset)) throw kinoError("invalid_request", `kino.catalog.search: offset must be a whole number from 0 to ${CAT.maxOffset}`);
      const r = await call("search", { q: o.q, limit: o.limit, offset: o.offset, order: o.order });
      return { items: itemsOut(r.items), total: r.total };
    },
    async get(ids) { const r = await call("get", { ids: await idsIn("get", ids) }); return itemsOut(r.items); },
    async remove(ids) { const r = await call("remove", { ids: await idsIn("remove", ids) }); return { count: r.count }; },
    ...(imports ? {
      async importFile(o) {
        await null;
        const bad = (m) => kinoError("invalid_request", "kino.catalog.importFile: " + m);
        if (o === null || typeof o !== "object" || Array.isArray(o)) throw kinoError("invalid_request", "kino.catalog.importFile takes { url, sha256, decrypt?, gzip? }");
        if (typeof o.url !== "string" || !/^https:\/\//i.test(o.url)) throw bad("url must be an https address");
        if (typeof o.sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(o.sha256)) throw bad("sha256 must be 64 hex characters");
        if (o.gzip !== undefined && o.gzip !== null && typeof o.gzip !== "boolean") throw bad("gzip must be a boolean");
        let decrypt = null;
        const d = o.decrypt;
        if (d !== undefined && d !== null) {
          if (typeof d !== "object" || Array.isArray(d)) throw bad("decrypt must be an object");
          for (const k of ["alg", "key", "iv"]) if (typeof d[k] !== "string") throw bad(`decrypt.${k} must be a string`);
          for (const k of ["keyEncoding", "ivEncoding"]) if (d[k] !== undefined && d[k] !== null && d[k] !== "hex" && d[k] !== "base64") throw bad(`decrypt.${k} must be "hex" or "base64"`);
          decrypt = { alg: d.alg, key: d.key, keyEncoding: d.keyEncoding ?? undefined, iv: d.iv, ivEncoding: d.ivEncoding ?? undefined };
        }
        const r = imports.start({ url: o.url, sha256: o.sha256, decrypt, gzip: o.gzip === true });
        if (r.error) throw kinoError(r.error.code, r.error.message);
        return { job: r.job };
      },
      async importStatus(job) {
        await null;
        if (typeof job !== "string") throw kinoError("invalid_request", "kino.catalog.importStatus takes a job id");
        const st = imports.status(job);
        if (!st) throw kinoError("not_found", "unknown or expired import job");
        return st;
      },
    } : {}),
    async clear() { await call("clear", {}); },
    async count() { return (await call("count", {})).count; },
  });
}

export { CATALOG_DAMAGED };

// ---------- byteSource (apiVersion 13): asking a plugin's read export as Kino's proxy does ----------

const readTurns = new WeakMap();

/**
 * Asks `plugin`'s `read({ handle, offset, length })` for a range of `stream` (a resolve answer `{ source: "plugin", handle,
 * size, mime }`) the way Kino's PluginByteStreams does: only for a manifest that declares byteSource at apiVersion 13 and a
 * plugin that exports `read`; only ranges Kino's proxy asks (offset a multiple of contract.byteSource.alignmentBytes and inside
 * the stream, length 1 to chunkBytes); one read at a time per plugin; at most readTimeoutMs; the answer checked by
 * `readAnswer` (exactly min(length, size - offset) bytes). Resolves with a Buffer; rejects with an Error saying why the
 * player would stop. What it does not mirror: the proxy's read-ahead, cache and seek scheduling.
 */
export async function askRead(plugin, manifest, stream, offset, length, { timeoutMs = contract.byteSource.readTimeoutMs } = {}) {
  const b = contract.byteSource;
  if (!allowsByteSource(manifest)) throw new Error(`the manifest does not declare "byteSource" at apiVersion ${b.apiVersion}: Kino ignores a { source: "plugin" } stream`);
  if (!plugin || typeof plugin[b.export] !== "function") throw new Error(`the plugin does not export ${b.export}(): the install fails with "El plugin no carga: le falta ${b.export}"`);
  const s = byteSourceOf(stream);
  if (!s) throw new Error(BYTE_STREAM_INVALID);
  const problem = readRangeProblem(offset, length, s.size);
  if (problem) throw new Error(`Kino never asks this range: ${problem}`);
  const before = readTurns.get(plugin) || Promise.resolve();
  const run = before.catch(() => {}).then(async () => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`read did not answer within ${timeoutMs / 1000} s: the video stops`)), timeoutMs); });
    try {
      const out = await Promise.race([Promise.resolve().then(() => plugin[b.export]({ handle: s.handle, offset, length })), late]);
      return readAnswer(JSON.parse(JSON.stringify(out === undefined ? null : out)), offset, length, s.size);
    } finally {
      clearTimeout(timer);
    }
  });
  readTurns.set(plugin, run);
  return run;
}

// ---------- imageSource (apiVersion 13): asking a plugin's image export as Kino does ----------

const imageTurns = new WeakMap();

/**
 * Asks `plugin`'s `image({ handle })` for the picture behind `ref` (`{ source: "plugin", handle }`, as your answer carries
 * it), the way Kino's PluginImages does: only for a manifest that declares imageSource at apiVersion 13 and a plugin that
 * exports `image`; one call at a time per plugin; at most contract.images.timeoutMs; the answer checked by `imageAnswer`
 * (canonical base64, at most maxBytes decoded, an allowed mime whose signature the bytes carry). Resolves with
 * `{ bytes: Buffer, mime }`; rejects with an Error naming why Kino would show the placeholder instead. What it does not
 * mirror: the wait behind playback reads, the 5-minute memory of a failed handle and the disk cache (the app's scheduling).
 */
export async function askImage(plugin, manifest, ref, { timeoutMs = contract.images.timeoutMs } = {}) {
  if (!allowsImageRefs(manifest)) throw new Error(`the manifest does not declare "${contract.images.capability}" at apiVersion ${contract.images.apiVersion}: a reference is no image`);
  if (!plugin || typeof plugin[contract.images.export] !== "function") throw new Error(`the plugin does not export ${contract.images.export}(): the install fails with "El plugin no carga: le falta ${contract.images.export}"`);
  const r = imageRefOf(ref);
  if (!r) throw new Error(`not an image reference: { source: "${contract.images.source}", handle } with a handle of 1 to ${contract.images.maxHandleChars} characters and no control character`);
  const before = imageTurns.get(plugin) || Promise.resolve();
  const run = before.catch(() => {}).then(async () => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`image did not answer within ${timeoutMs / 1000} s: Kino shows the placeholder`)), timeoutMs); });
    try {
      const out = await Promise.race([Promise.resolve().then(() => plugin[contract.images.export]({ handle: r.handle })), late]);
      return imageAnswer(JSON.parse(JSON.stringify(out === undefined ? null : out)));
    } finally {
      clearTimeout(timer);
    }
  });
  imageTurns.set(plugin, run);
  return run;
}

// --- kino.room (apiVersion 14, capability "room", Task 8l, contract.kinoRoom) -------------------------------------------------
// The app's rules (PluginRoomPayload, PluginRooms), shared through test/room-cases.json. The kit has no tunnel: createKitRoom is an
// in-memory room with two simulated members, so a plugin's room logic runs offline with the same answers and refusals.

const RL = contract.kinoRoom.limits;
const ROOM_SPACES = /[ \t\n\v\f\r]+/g;
const ROOM_SCRUB = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** The plugin's JSON text as a room payload: `{ ok: true, value }` or `{ ok: false, why }` (PluginRoomPayload.check). */
export function roomPayloadVerdict(text) {
  if (typeof text !== "string") return { ok: false, why: "the payload must be an object" };
  if (Buffer.byteLength(text, "utf8") > RL.maxPayloadBytes) return { ok: false, why: `the payload is over ${RL.maxPayloadBytes} bytes` };
  // Counted on the raw text before parsing, as the app does (PluginRoomPayload.rawDepth): strings skipped.
  if (roomRawDepth(text, RL.maxPayloadDepth) > RL.maxPayloadDepth) return { ok: false, why: `the payload is deeper than ${RL.maxPayloadDepth} levels` };
  let value;
  try { value = JSON.parse(text); } catch { return { ok: false, why: "the payload is not JSON" }; }
  if (!plainObject(value)) return { ok: false, why: "the payload must be an object" };
  const depth = (v) => (Array.isArray(v) ? 1 + Math.max(0, ...v.map(depth)) : plainObject(v) ? 1 + Math.max(0, ...Object.values(v).map(depth)) : 0);
  if (depth(value) > RL.maxPayloadDepth) return { ok: false, why: `the payload is deeper than ${RL.maxPayloadDepth} levels` };
  return { ok: true, value };
}

/** The deepest nesting of objects and arrays in JSON [text], without parsing (PluginRoomPayload.rawDepth). */
export function roomRawDepth(text, limit) {
  let depth = 0;
  let max = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") { depth++; if (depth > max) { max = depth; if (max > limit) return max; } }
    else if (c === "}" || c === "]") { if (depth > 0) depth--; }
    // Strict JSON only, as the app (review N1): the words true/false/null whole, else only separators and number characters.
    else if (c === "t" || c === "f" || c === "n") {
      const word = ["true", "false", "null"].find((w) => text.startsWith(w, i));
      if (!word) return Number.MAX_SAFE_INTEGER;
      i += word.length - 1;
    }
    else if (!ROOM_STRICT_OUTSIDE.has(c)) return Number.MAX_SAFE_INTEGER;
  }
  return max;
}
const ROOM_STRICT_OUTSIDE = new Set(":, \t\n\r0123456789+-.eE");

/** A display name as Kino keeps it (PluginRoomPayload.name): breaks as spaces, scrubbed, collapsed, trimmed, at most [max] code points. */
export function roomName(raw, max) {
  const s = String(raw ?? "").replace(ROOM_SPACES, " ").replace(ROOM_SCRUB, "").replace(ROOM_SPACES, " ").trim();
  const points = Array.from(s);
  return points.length <= max ? s : points.slice(0, max).join("").trim();
}

/** A typed room code as Kino reads it (PluginRoomCrypto.normalizeCode): spaces and hyphens dropped, codeDigits.min to .max digits, or null. */
export function roomCode(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[ -]/g, "");
  const D = contract.kinoRoom.codeDigits;
  return new RegExp(`^[0-9]{${D.min},${D.max}}$`).test(s) ? s : null;
}

/** One member's sending budget (RoomRateWindow): perSecond, perMinute and bytesPerMinute. */
function roomRateWindow(now) {
  const sent = [];
  return (bytes) => {
    const t = now();
    while (sent.length && t - sent[0].at >= 60_000) sent.shift();
    if (sent.filter((s) => t - s.at < 1000).length >= RL.perSecond) return false;
    if (sent.length >= RL.perMinute) return false;
    if (sent.reduce((n, s) => n + s.bytes, 0) + bytes > RL.bytesPerMinute) return false;
    sent.push({ at: t, bytes });
    return true;
  };
}

/** A bounded mailbox (RoomMailbox): the last mailboxEvents of the last mailboxMs, seq only grows. */
function roomMailbox(now) {
  const events = [];
  let next = 1;
  const prune = () => { while (events.length && now() - events[0].at > RL.mailboxMs) events.shift(); };
  return {
    add(from, kind, payload, name) {
      prune();
      const e = { seq: next++, from, kind, at: now() };
      if (payload !== undefined) e.payload = payload;
      if (name !== undefined) e.name = name;
      events.push(e);
      while (events.length > RL.mailboxEvents) events.shift();
    },
    after(since, limit) {
      prune();
      const out = events.filter((e) => e.seq > since);
      return { events: out.slice(0, limit).map(({ at, ...e }) => JSON.parse(JSON.stringify(e))), more: out.length > limit };
    },
  };
}

/**
 * The kit's stand-in for the Internet a room lives on: two simulated members. When the plugin opens a room, "Bea" (mbea0001)
 * and "Caro" (mcaro002) join it at once; a test makes them speak with [say] and leave with [leave], and reads what they got in
 * [received]. A room to join is waiting at [remote] (its words and code): its simulated host is "Kit" and "Bea" is a guest
 * there too. Any other words are room_unreachable, a wrong code room_denied.
 */
export function createKitRoom({ now = Date.now } = {}) {
  const sims = [{ memberId: "mbea0001", name: "Bea" }, { memberId: "mcaro002", name: "Caro" }];
  const received = Object.fromEntries(sims.map((s) => [s.memberId, []]));
  const remote = { words: "kit-remote-room-words", code: "111122223333", hostName: "Kit" };
  return { sims, received, remote, now, hosted: null, joined: [], created: new Map(), say: null, leave: null };
}

/** kino.room over [kitRoom] for [manifest] (createKino wires it), with the app's gates. */
function kitRoomApi(manifest, kitRoom, { revoked, callFunction, syncCall, now }) {
  const R = contract.kinoRoom;
  const declared = () => (manifest.capabilities || []).includes(R.capability) && !revoked;
  const deny = (why) => kinoError("permission_denied", `kino.room ${why}`);
  const bad = (why) => kinoError("bad_request", `kino.room: ${why}`);
  // A screen.web game's rooms (the app's PluginRooms isWebGame, audit 5 §3): keyed on the plugin, so its script gets the page's rules.
  const webGame = callFunction === "webScreen" || !!manifest.screen?.web;
  const gate = (op) => {
    if (!declared()) throw deny('needs the "room" capability, approved and switched on');
    if (syncCall) throw deny("never answers a background call");
    if ((op === "open" || op === "join") && callFunction !== null && !R.openFrom.includes(callFunction)) throw deny(`.${op} only runs from the person's own action (${R.openFrom.join(", ")})`);
    if (["send", "inbox", "members"].includes(op) && callFunction !== null && !R.trafficFrom.includes(callFunction)) throw deny(`.${op} only runs from an open screen or panel`);
  };
  const intIn = (o, k, min, max, dflt) => {
    if (o[k] === undefined || o[k] === null) return dflt;
    if (!Number.isInteger(o[k]) || o[k] < min || o[k] > max) throw bad(`${k} must be a whole number from ${min} to ${max}`);
    return o[k];
  };
  const opts = (o) => { if (o !== undefined && o !== null && !plainObject(o)) throw bad("the options must be an object"); return o || {}; };
  const select = (o) => {
    const s = o.session;
    let found;
    if (s === undefined || s === null) found = kitRoom.joined[0] || kitRoom.hosted;
    else if (s === R.hostedSession) found = kitRoom.hosted;
    else if (typeof s === "string") found = kitRoom.joined.find((j) => j.handle === s);
    else throw bad('session must be "hosted" or a handle from join');
    if (!found) throw kinoError("room_closed", "kino.room: not in that room");
    return found;
  };
  const membersOf = (session) => session.members.map((m) => ({ memberId: m.memberId, name: m.name, host: m.memberId === R.hostId }));

  kitRoom.say = (memberId, payload, { to } = {}) => {
    const p = roomPayloadVerdict(JSON.stringify(payload));
    if (!p.ok) throw new Error(p.why);
    if (kitRoom.hosted && kitRoom.hosted.members.some((m) => m.memberId === memberId)) kitRoom.hosted.mailbox.add(memberId, "msg", p.value);
    for (const j of kitRoom.joined) if (to === undefined || to === j.memberId) j.mailbox.add(memberId, "msg", p.value);
  };
  kitRoom.leave = (memberId) => {
    for (const s of [kitRoom.hosted, ...kitRoom.joined].filter(Boolean)) {
      if (!s.members.some((m) => m.memberId === memberId)) continue;
      s.members = s.members.filter((m) => m.memberId !== memberId);
      s.mailbox.add(memberId, memberId === R.hostId ? "closed" : "leave");
    }
  };

  const api = {
    async open(options) {
      await null;
      gate("open");
      const o = opts(options);
      const ttl = intIn(o, "ttlMin", RL.minTtlMin, RL.maxTtlMin, RL.defaultTtlMin);
      const max = intIn(o, "max", RL.minMembers, RL.maxMembers, RL.defaultMembers);
      // Task 8w: a shorter code on request (contract.kinoRoom.codeDigits).
      // A screen.web game's rooms use codeDigits.webMin or more (the app's PluginRooms, audit 5 §3).
      const minDigits = webGame ? R.codeDigits.webMin : R.codeDigits.min;
      const digits = intIn(o, "codeDigits", minDigits, R.codeDigits.max, R.codeDigits.default);
      let code = null;
      let expiresAtMs = now() + ttl * 60_000;
      if (o.code !== undefined) {
        code = roomCode(o.code);
        if (!code || code.length < minDigits) throw bad(`code must be ${minDigits} to ${R.codeDigits.max} digits`);
        if (o.codeDigits !== undefined && o.codeDigits !== code.length) throw bad("codeDigits does not match the code");
        const inRoom = kitRoom.joined.find((j) => j.code === code)?.expiresAtMs ?? (kitRoom.created.get(code) > now() ? kitRoom.created.get(code) : undefined);
        if (inRoom === undefined) throw deny(".open: that code is not of a room this plugin is in");
        expiresAtMs = Math.min(expiresAtMs, inRoom);
      }
      if (kitRoom.hosted) throw kinoError("room_busy", "kino.room.open: this device already hosts a room");
      if (kitRoom.joined.length >= RL.maxSlotsPerPlugin) throw kinoError("room_busy", `kino.room: this plugin already holds ${RL.maxSlotsPerPlugin} of this device's rooms`);
      code = code || Array.from({ length: digits }, () => Math.floor(Math.random() * 10)).join("");
      const words = `kit-room-words-${kitRoom.created.size + 1}`;
      const mailbox = roomMailbox(now);
      const hosted = { code, words, expiresAtMs, max, mailbox, rate: roomRateWindow(now), name: roomName(o.name, RL.maxHostNameChars), members: [{ memberId: R.hostId, name: roomName(o.name, RL.maxHostNameChars) }] };
      for (const s of kitRoom.sims.slice(0, max - 1)) { hosted.members.push({ ...s }); mailbox.add(s.memberId, "join", undefined, s.name); }
      kitRoom.hosted = hosted;
      kitRoom.created.set(code, expiresAtMs);
      return { code, words, expiresAtMs };
    },
    async join(options) {
      await null;
      gate("join");
      const o = opts(options);
      const words = typeof o.words === "string" ? o.words.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/\.trycloudflare\.com$/, "") : "";
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(words)) throw bad("words are the endpoint's words");
      // Kino's own room-code dialog is the only join a game gets (the page's kino.room.join); the kit has no such dialog.
      if (webGame) throw deny(".join: a game joins only with the code the person types in Kino's own dialog (the page's kino.room.join)");
      const code = roomCode(o.code);
      const minDigits = R.codeDigits.min;
      if (!code || code.length < minDigits) throw bad(`code must be ${minDigits} to ${R.codeDigits.max} digits`);
      const same = kitRoom.joined.find((j) => j.code === code);
      if (!same && kitRoom.joined.length >= RL.maxJoined) throw kinoError("room_busy", `kino.room.join: this device is already in ${RL.maxJoined} rooms`);
      if (!same && kitRoom.joined.length + (kitRoom.hosted ? 1 : 0) >= RL.maxSlotsPerPlugin) throw kinoError("room_busy", `kino.room: this plugin already holds ${RL.maxSlotsPerPlugin} of this device's rooms`);
      if (kitRoom.hosted && kitRoom.hosted.words === words) throw bad("that is this device's own room");
      if (words !== kitRoom.remote.words) throw kinoError("room_unreachable", "kino.room: the room can't be reached");
      // Task 8w: after limits.maxFailedJoins wrong codes in all, the remote room closes itself, as the app's host does.
      if (kitRoom.remote.closed) throw kinoError("room_closed", "kino.room: the room is closed");
      if (code !== kitRoom.remote.code) {
        kitRoom.remote.failedJoins = (kitRoom.remote.failedJoins || 0) + 1;
        if (kitRoom.remote.failedJoins >= RL.maxFailedJoins) kitRoom.remote.closed = true;
        throw kinoError("room_denied", "kino.room: wrong code");
      }
      if (same) kitRoom.joined.splice(kitRoom.joined.indexOf(same), 1);
      const memberId = "mkit" + String(kitRoom.joined.length + 1).padStart(4, "0");
      const handle = "jkit" + String(Date.now() % 1000).padStart(3, "0") + kitRoom.joined.length;
      const session = {
        handle, code, words, memberId, expiresAtMs: now() + RL.defaultTtlMin * 60_000, mailbox: roomMailbox(now), rate: roomRateWindow(now),
        hostName: kitRoom.remote.hostName,
        members: [{ memberId: R.hostId, name: kitRoom.remote.hostName }, { ...kitRoom.sims[0] }, { memberId, name: roomName(o.name, RL.maxMemberNameChars) }],
      };
      kitRoom.joined.push(session);
      return { handle, memberId, host: { name: session.hostName }, expiresAtMs: session.expiresAtMs };
    },
    async send(payload, options) {
      await null;
      gate("send");
      if (!plainObject(payload)) throw bad("the payload must be an object");
      const text = JSON.stringify(payload);
      const v = roomPayloadVerdict(text);
      if (!v.ok) throw bad(v.why);
      const o = opts(options);
      if (o.to !== undefined && o.to !== null && typeof o.to !== "string") throw bad("to must be a member id");
      const session = select(o);
      const bytes = Buffer.byteLength(text, "utf8");
      if (session === kitRoom.hosted) {
        const targets = o.to === undefined || o.to === null || o.to === "all" ? session.members.filter((m) => m.memberId !== R.hostId) : session.members.filter((m) => m.memberId === o.to && m.memberId !== R.hostId);
        if (!targets.length && o.to !== undefined && o.to !== null && o.to !== "all") throw bad("that member id is not in the room");
        if (!session.rate(bytes)) throw kinoError("rate_limited", "kino.room.send: too many messages");
        for (const t of targets) (kitRoom.received[t.memberId] ||= []).push(v.value);
      } else {
        if (o.to !== undefined && o.to !== null && o.to !== R.hostId && o.to !== "all") throw bad('a guest writes to the host or to "all"');
        if (!session.rate(bytes)) throw kinoError("rate_limited", "kino.room.send: too many messages");
        (kitRoom.received[R.hostId] ||= []).push(v.value);
      }
      return undefined;
    },
    async inbox(options) {
      await null;
      gate("inbox");
      const o = opts(options);
      const since = Number.isFinite(o.since) ? Math.max(0, Math.floor(o.since)) : 0;
      const limit = intIn(o, "limit", 1, RL.maxInboxLimit, RL.defaultInboxLimit);
      const { events, more } = select(o).mailbox.after(since, limit);
      return { events, last: events.length ? events[events.length - 1].seq : since, more, reachable: true };
    },
    async members(options) {
      await null;
      gate("members");
      return membersOf(select(opts(options)));
    },
    async close(options) {
      await null;
      gate("close");
      const o = opts(options);
      let session;
      try { session = select(o); } catch { return undefined; }
      if (session === kitRoom.hosted) kitRoom.hosted = null;
      else kitRoom.joined.splice(kitRoom.joined.indexOf(session), 1);
      return undefined;
    },
    async state() {
      await null;
      gate("state");
      const h = kitRoom.hosted;
      return {
        role: h ? "host" : kitRoom.joined.length ? "guest" : "none",
        joined: kitRoom.joined.map((j) => ({ handle: j.handle, memberId: j.memberId, host: { name: j.hostName }, expiresAtMs: j.expiresAtMs, reachable: true })),
        hosted: h ? { code: h.code, words: h.words, expiresAtMs: h.expiresAtMs, members: h.members.length } : null,
      };
    },
  };
  return Object.freeze(api);
}

// --- kino.ai (apiVersion 14, capability "ai", Task 8r, contract.kinoAi) --------------------------------------------------------
// The app's rules (PluginAiBridge), shared through test/ai-cases.json. The kit has no AI: [model] is a fake that answers canned
// replies or errors, so a plugin's parsing, validation and fallbacks run offline with the app's refusals and limits.

const AL = contract.kinoAi.limits;
const AI_BAD = `kino.ai.ask takes { prompt: a non-empty string, or messages: 1 to ${AL.maxMessages} of { role, content, toolCallId?, toolCalls? }; system?: a string, json?: true or false, maxChars?: a whole number from 1 to ${AL.maxChars}, tools?: up to ${AL.maxTools} of { name, description?, parameters: an object }, toolChoice?: "auto", "none", "required" or { name } }`;
/** What the kit's fake answers when nobody set one (KINO_AI_REPLY, KINO_AI_ERROR or createKino's `ai`). */
export const KIT_AI_MODEL = "kit/fake";
export const KIT_AI_REPLY = "(kit) Kino's text AI is not in the kit: set KINO_AI_REPLY or pass ai to createKino";

/** UTF-8 bytes, as the app counts a prompt (PluginJobs.utf8Bytes): a lone surrogate counts 3. */
export const aiBytes = (s) => Buffer.byteLength(String(s), "utf8");

/**
 * The request [options] as the app reads it (prelude.js, PluginAiBridge.parse): `{ ok: true, request: { prompt, system, json,
 * maxChars } }` or `{ ok: false, error, message }`.
 */
export function aiRequestVerdict(options) {
  const fail = (error, message) => ({ ok: false, error, message });
  const bad = () => fail("refused", AI_BAD);
  if (!plainObject(options)) return bad();
  const { prompt, system, json, maxChars, messages, tools, toolChoice } = options;
  const nil = (v) => v === undefined || v === null;
  // Exactly one of prompt and messages.
  if (nil(prompt) === nil(messages)) return bad();
  if (!nil(prompt) && (typeof prompt !== "string" || prompt.length === 0)) return bad();
  if (system !== undefined && system !== null && typeof system !== "string") return bad();
  if (json !== undefined && json !== null && typeof json !== "boolean") return bad();
  if (maxChars !== undefined && maxChars !== null && !(Number.isInteger(maxChars) && maxChars >= 1 && maxChars <= AL.maxChars)) return bad();
  let msgs = null;
  if (!nil(messages)) {
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > AL.maxMessages) return bad();
    msgs = [];
    for (const m of messages) {
      if (!plainObject(m) || !contract.kinoAi.messageRoles.includes(m.role)) return bad();
      const calls = m.toolCalls;
      if (!nil(calls)) {
        if (m.role !== "assistant" || !Array.isArray(calls) || calls.length > AL.maxTools) return bad();
        for (const c of calls) if (!plainObject(c) || typeof c.id !== "string" || typeof c.name !== "string" || typeof c.arguments !== "string") return bad();
      }
      const hasCalls = Array.isArray(calls) && calls.length > 0;
      if (!(typeof m.content === "string" || (hasCalls && nil(m.content)))) return bad();
      if (m.role === "tool" ? typeof m.toolCallId !== "string" || m.toolCallId.length === 0 : !nil(m.toolCallId)) return bad();
      msgs.push({ role: m.role, content: m.content ?? "", ...(m.role === "tool" ? { toolCallId: m.toolCallId } : {}), ...(hasCalls ? { toolCalls: calls } : {}) });
    }
  }
  let toolList = [];
  if (!nil(tools)) {
    if (!Array.isArray(tools) || tools.length > AL.maxTools) return bad();
    const nameRe = new RegExp(contract.kinoAi.toolNamePattern);
    for (const t of tools) {
      if (!plainObject(t) || typeof t.name !== "string" || !nameRe.test(t.name) || !plainObject(t.parameters)) return bad();
      if (!nil(t.description) && typeof t.description !== "string") return bad();
      if (aiBytes(JSON.stringify(t.parameters)) > AL.maxToolParametersBytes) return bad();
      toolList.push({ name: t.name, description: t.description ?? null, parameters: t.parameters });
    }
  }
  let choice = null;
  if (!nil(toolChoice)) {
    if (typeof toolChoice === "string" ? !contract.kinoAi.toolChoices.includes(toolChoice) : !(plainObject(toolChoice) && typeof toolChoice.name === "string" && new RegExp(contract.kinoAi.toolNamePattern).test(toolChoice.name))) return bad();
    choice = toolChoice;
  }
  if (typeof prompt === "string" && aiBytes(prompt) > AL.maxPromptBytes) return fail("too_large", `kino.ai.ask: the prompt is over ${AL.maxPromptBytes} bytes`);
  if (typeof system === "string" && aiBytes(system) > AL.maxSystemBytes) return fail("too_large", `kino.ai.ask: the system text is over ${AL.maxSystemBytes} bytes`);
  if (JSON.stringify(options).length > AL.maxRequestChars) return fail("too_large", "kino.ai.ask: the request is too large");
  return { ok: true, request: { prompt: nil(prompt) ? null : prompt, messages: msgs, tools: toolList, toolChoice: choice, system: typeof system === "string" && system.length ? system : null, json: json === true, maxChars: maxChars ?? AL.defaultMaxChars } };
}

/** [text] cut to at most [maxChars] UTF-16 units, never inside a surrogate pair (PluginAi.cut). */
export function aiCut(text, maxChars) {
  if (text.length <= maxChars) return text;
  const c = text.charCodeAt(maxChars - 1);
  return text.slice(0, c >= 0xD800 && c <= 0xDBFF ? maxChars - 1 : maxChars);
}

/**
 * The per-plugin pseudonym kino.identity.telegram answers as `id` (contract.kinoIdentity.pseudonymPrefix, PluginIdentity.pseudonym):
 * the first 32 lowercase hex characters of SHA-256 over UTF-8 `"kino-identity-v1\n" + pluginId + "\n" + telegramId` (decimal).
 * Stable for one plugin on every install, different between plugins; never the Telegram id itself.
 */
export function identityPseudonym(pluginId, telegramId) {
  const I = contract.kinoIdentity;
  return createHash("sha256").update(I.pseudonymPrefix + pluginId + "\n" + String(telegramId), "utf8").digest("hex").slice(0, I.pseudonymHexChars);
}

/**
 * The exact bytes a challenge's signature covers (PluginIdentity.signedBytes), UTF-8: contract.kinoIdentity.signaturePrefix
 * (`"kino-identity-v2\n"`) + pluginId + "\n" + challenge + "\n" + author + "\n" + codeHash.
 */
export function identitySignedBytes(pluginId, challenge, author, codeHash) {
  return Buffer.from(contract.kinoIdentity.signaturePrefix + pluginId + "\n" + challenge + "\n" + author + "\n" + codeHash, "utf8");
}

/** The kit's per-plugin device keys (the app keeps one non-exportable P-256 pair per install and plugin in the Android Keystore). */
const kitIdentityKeys = new Map();
function kitIdentityKey(pluginId) {
  let k = kitIdentityKeys.get(pluginId);
  if (!k) { k = generateKeyPairSync("ec", { namedCurve: "P-256" }); kitIdentityKeys.set(pluginId, k); }
  return k;
}

/**
 * kino.identity for [manifest] (apiVersion 15, capability "identity", contract.kinoIdentity), with the app's gates
 * (PluginIdentityBridge): the capability and [revoked] (KINO_IDENTITY_REVOKED=1) give permission_denied, so does a call that is
 * not the person's (only contract.kinoIdentity.fromFunctions, never a timer tick, a job or a sync call); a bad options object or
 * challenge bad_request; past perMinute rate_limited. The fake account: env KINO_IDENTITY_TG (a whole number; "0" or "none":
 * no account, not_available) else 1000001, and KINO_IDENTITY_TOKEN else a fake token. The answer: `{ id, token }` (id the
 * per-plugin pseudonym, [identityPseudonym]) and, with a challenge, `deviceKey` (SPKI DER, base64url), `author` (env
 * KINO_IDENTITY_AUTHOR, else "": the kit verifies no author signature), `codeHash` (lowercase hex SHA-256 of [entryFile], the
 * entry the kit loaded; "" when none was given) and `signature` (SHA256withECDSA DER over [identitySignedBytes], base64url)
 * from an in-memory P-256 key per plugin id.
 */
export function kitIdentityApi(manifest, { revoked = false, origin = () => ({}), syncCall = false, env = process.env, now = Date.now, entryFile = null } = {}) {
  const I = contract.kinoIdentity;
  const bucket = tokenBucket(I.perMinute, 60_000, now);
  const challengeRe = new RegExp(I.challengePattern);
  async function telegram(options) {
    await null;
    if (!(manifest.capabilities || []).includes(I.capability) || revoked || env.KINO_IDENTITY_REVOKED === "1") {
      throw kinoError("permission_denied", 'kino.identity needs the "identity" capability, approved and switched on by the person');
    }
    const o = origin();
    if (syncCall || o.job || o.tick || !I.fromFunctions.includes(o.fn)) {
      throw kinoError("permission_denied", `kino.identity only answers inside a call the person started (${I.fromFunctions.join(", ")})`);
    }
    if (options !== undefined && options !== null && !plainObject(options)) throw kinoError("bad_request", I.badRequestMessage);
    if (options && Object.keys(options).some((k) => k !== "challenge")) throw kinoError("bad_request", I.badRequestMessage);
    const challenge = options?.challenge;
    if (challenge !== undefined && challenge !== null && (typeof challenge !== "string" || !challengeRe.test(challenge))) {
      throw kinoError("bad_request", I.badRequestMessage);
    }
    if (!bucket.take()) throw kinoError("rate_limited", `too many kino.identity calls (at most ${I.perMinute} a minute)`);
    const rawTg = env.KINO_IDENTITY_TG;
    const tg = rawTg === undefined ? 1000001 : /^[1-9]\d{0,17}$/.test(rawTg) ? rawTg : null;
    if (tg === null) throw kinoError("not_available", "kino.identity: this device was never validated with a Telegram account");
    const out = { id: identityPseudonym(manifest.id, tg), token: env.KINO_IDENTITY_TOKEN || "kit-gate-token." + tg };
    if (typeof challenge === "string") {
      const k = kitIdentityKey(manifest.id);
      const author = env.KINO_IDENTITY_AUTHOR || "";
      const codeHash = entryFile ? createHash("sha256").update(readFileSync(entryFile)).digest("hex") : "";
      out.deviceKey = k.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
      out.signature = nodeSign("sha256", identitySignedBytes(manifest.id, challenge, author, codeHash), k.privateKey).toString("base64url");
      out.author = author;
      out.codeHash = codeHash;
    }
    return Object.freeze(out);
  }
  return Object.freeze({ telegram });
}

/**
 * kino.ai for [manifest] (createKino wires it), with the app's gates: the capability and [revoked] (KINO_AI_REVOKED=1), the origin
 * ([origin]: aiOriginAllowed over the running export and its screen marks; a sync call never), the request, a job run's request
 * budget ([origin]'s `takeRequest`, job.mjs), one in flight, perMinute and perDay, timeoutMs. [model] is the fake:
 * `async ({ system, prompt, json, maxChars }) => string | { text, model? } | { error, message? } | null` (null: unavailable);
 * without it, env KINO_AI_ERROR (an error code) or KINO_AI_REPLY (the reply), else [KIT_AI_REPLY] ("{}" when json is asked).
 */
/**
 * Device-wide counters (PluginAiBridge's DEVICE_KEY count and its in-flight count). The kit runs one plugin, so each kitAiApi gets
 * its own by default; pass the same [kitAiDevice] to several to see the device-wide caps (contract.kinoAi.limits.devicePerDay,
 * deviceMaxInFlight) across plugins.
 */
export function kitAiDevice() { return { day: -1, used: 0, inFlight: 0 }; }

export function kitAiApi(manifest, { model = undefined, revoked = false, origin = () => ({}), syncCall = false, env = process.env, now = Date.now, timeoutMs = AL.timeoutMs, device = kitAiDevice() } = {}) {
  // A strict sliding window: at most perMinute asks in any 60 s (PluginAiBridge.takeWindow).
  const window = [];
  const takeWindow = () => {
    const t = now();
    while (window.length && t - window[0] >= 60_000) window.shift();
    if (window.length >= AL.perMinute) return false;
    window.push(t);
    return true;
  };
  let day = -1, used = 0, inFlight = 0;
  const fail = (error, message) => Object.freeze({ ok: false, error, message });
  const fake = typeof model === "function" ? model : async ({ json }) => {
    if (env.KINO_AI_ERROR) return { error: env.KINO_AI_ERROR };
    if (typeof env.KINO_AI_REPLY === "string") return env.KINO_AI_REPLY;
    return json ? "{}" : KIT_AI_REPLY;
  };
  async function ask(options) {
    await null;
    const o = origin();
    if (syncCall || !aiOriginAllowed(o)) return fail("refused", `kino.ai.ask only runs from the person's own action (${contract.kinoAi.fromFunctions.join(", ")}) or a scheduled job`);
    if (!(manifest.capabilities || []).includes(contract.kinoAi.capability) || revoked || env.KINO_AI_REVOKED === "1") {
      return fail("refused", 'kino.ai.ask needs the "ai" capability, approved and switched on by the person');
    }
    const v = aiRequestVerdict(options);
    if (!v.ok) return fail(v.error, v.message);
    if (inFlight >= AL.maxInFlight) return fail("rate_limited", `kino.ai.ask: at most ${AL.maxInFlight} asks at a time`);
    inFlight++;
    let deviceSlot = false;
    try {
      if (device.inFlight >= AL.deviceMaxInFlight) return fail("rate_limited", "kino.ai.ask: Kino's text AI is busy with other plugins, try again shortly");
      device.inFlight++;
      deviceSlot = true;
      const today = Math.floor(now() / 86_400_000);
      if (today !== day) { day = today; used = 0; }
      if (today !== device.day) { device.day = today; device.used = 0; }
      if (used >= AL.perDay) return fail("rate_limited", `kino.ai.ask: at most ${AL.perDay} asks a day`);
      if (device.used >= AL.devicePerDay) return fail("rate_limited", `kino.ai.ask: this device's plugins already made ${AL.devicePerDay} asks today`);
      // A job's request is taken only once the ask passes the limits above (PluginAiBridge, fix round 1 M2).
      if (!takeWindow()) return fail("rate_limited", `kino.ai.ask: at most ${AL.perMinute} asks a minute`);
      if (typeof o.takeRequest === "function" && !o.takeRequest()) return fail("rate_limited", `kino.ai.ask: a scheduled job makes at most ${contract.kinoJobs.limits.maxFetches} requests per run`);
      used++;
      device.used++;
      const r = v.request;
      const system = [r.system, r.json ? contract.kinoAi.jsonInstruction : null].filter((s) => s).join("\n\n") || null;
      let timer;
      const late = new Promise((resolveLate) => { timer = setTimeout(() => resolveLate({ late: true }), timeoutMs); });
      let answer;
      try {
        answer = await Promise.race([Promise.resolve().then(() => fake({ system, prompt: r.prompt, json: r.json, maxChars: r.maxChars, ...(r.messages ? { messages: r.messages } : {}), ...(r.tools.length ? { tools: r.tools } : {}), ...(r.toolChoice ? { toolChoice: r.toolChoice } : {}) })), late]);
      } catch {
        answer = null;
      } finally {
        clearTimeout(timer);
      }
      if (answer && answer.late === true) return fail("timeout", `kino.ai.ask: no answer within ${timeoutMs / 1000} s`);
      if (answer && typeof answer === "object" && typeof answer.error === "string") {
        const code = contract.kinoAi.errorCodes.includes(answer.error) ? answer.error : "refused";
        const err = fail(code, typeof answer.message === "string" ? answer.message : `kino.ai.ask: ${code} (the kit's fake)`);
        return code === "rate_limited" && Number.isInteger(answer.retryAfterMs) ? Object.freeze({ ...err, retryAfterMs: answer.retryAfterMs }) : err;
      }
      const text = typeof answer === "string" ? answer : answer && typeof answer.text === "string" ? answer.text : answer && Array.isArray(answer.toolCalls) ? "" : null;
      if (text === null) return fail("unavailable", "kino.ai.ask: Kino's text AI could not answer now");
      const name = answer && typeof answer === "object" && typeof answer.model === "string" ? answer.model : KIT_AI_MODEL;
      const calls = answer && typeof answer === "object" && Array.isArray(answer.toolCalls) && answer.toolCalls.length
        ? answer.toolCalls.map((c) => Object.freeze({ id: String(c.id), name: String(c.name), arguments: typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments ?? {}) }))
        : null;
      return Object.freeze({ ok: true, text: aiCut(text, r.maxChars), model: name, ...(calls ? { toolCalls: Object.freeze(calls) } : {}) });
    } finally {
      if (deviceSlot) device.inFlight--;
      inFlight--;
    }
  }
  return Object.freeze({ ask, tools: true });
}
