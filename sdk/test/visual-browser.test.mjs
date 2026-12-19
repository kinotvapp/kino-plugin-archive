// node --test plugins/sdk/test/visual-browser.test.mjs   (Node 18+)
// The kit's twin of the app's VisualBrowserTest: same inputs, same expectations, so the two implementations cannot drift.
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract, validateManifest } from "../contract.mjs";
import { consentLines } from "../validate.mjs";
import { createKino } from "../kino-shim.mjs";
import { kitCall, kitScreenCall } from "../kit-call.mjs";
import { answerFor, selectLocalStorage, cutForSettings, effectiveUserAgent, formatStored, globMatches, navigationAllowed, parseOptions, selectCookies, stripWebViewMarker } from "../visual-browser.mjs";

const hosts = ["accounts.google.com", "music.youtube.com", "*.example.org"];
const secrets = ["cookieHeader"];
const ok = (o) => parseOptions(o, hosts, secrets).options;
const bad = (o) => parseOptions(o, hosts, secrets).error;
const manifest = (extra = {}) => ({ id: "ytm", name: "YT", version: "1.0.0", apiVersion: 20, entry: "plugin.js", hosts, capabilities: ["search", "resolve"], visualBrowser: true,
  settings: [{ key: "cookieHeader", label: "Cookies", type: "password" }], ...extra });

test("visualBrowser: the contract's numbers", () => {
  const V = contract.visualBrowser;
  assert.equal(V.apiVersion, 20);
  assert.equal(contract.maxApiVersion, 42);
  assert.deepEqual([V.maxTimeoutMs, V.minTimeoutMs, V.maxCookies, V.maxCookieChars, V.maxHtmlChars], [600000, 5000, 64, 16384, 2000000]);
  assert.deepEqual(V.errorCodes, ["bad_args", "forbidden", "unavailable", "busy", "store_failed"]);
  assert.deepEqual(V.fromFunctions, contract.qr.fromFunctions);
});

test("visualBrowser: a minimal request takes the defaults", () => {
  const o = ok({ url: "https://accounts.google.com/ServiceLogin?continue=x" });
  assert.equal(o.userAgent, null);
  assert.equal(o.timeoutMs, 600000);
  assert.equal(o.hasDoneWhen, false);
  assert.equal(o.storeAs, null);
});

test("visualBrowser: the address must be https on a declared host", () => {
  for (const u of ["http://accounts.google.com/", "https://evil.example/", "https://accounts.google.com:8443/", "https://user:pw@accounts.google.com/", "https://127.0.0.1/", "https://localhost/", "https://example.org/", "ftp://accounts.google.com/", "not a url"]) {
    assert.ok(bad({ url: u }).startsWith("kino.visualBrowser.open: url"), u);
  }
  assert.ok(ok({ url: "https://login.example.org/x" }));
  assert.match(bad({ url: 123 }), /url must be a string/);
  assert.match(bad([1]), /takes \{/);
  assert.match(bad({ url: "https://accounts.google.com/" + "a".repeat(2100) }), /over/);
});

test("visualBrowser: title, doneWhen and collect", () => {
  assert.equal(ok({ url: "https://music.youtube.com/", title: "  YouTube Music " }).title, "YouTube Music");
  assert.equal(ok({ url: "https://music.youtube.com/", title: "   " }).title, null);
  for (const t of ["a\nb", "a‮b", "x".repeat(61), 5]) assert.match(bad({ url: "https://music.youtube.com/", title: t }), /title/);
  const o = ok({ url: "https://music.youtube.com/", doneWhen: { cookies: ["SAPISID", "SID"], urlMatches: "https://music.youtube.com/*" } });
  assert.deepEqual(o.doneCookies, ["SAPISID", "SID"]);
  assert.equal(o.hasDoneWhen, true);
  assert.equal(ok({ url: "https://music.youtube.com/", doneWhen: {} }).hasDoneWhen, false);
  assert.match(bad({ url: "https://music.youtube.com/", doneWhen: { cookies: ["a b"] } }), /not a cookie name/);
  assert.match(bad({ url: "https://music.youtube.com/", doneWhen: { cookies: "SID" } }), /list of cookie names/);
  assert.match(bad({ url: "https://music.youtube.com/", collect: { cookies: Array.from({ length: 33 }, (_, i) => `c${i}`) } }), /more than/);
  const c = ok({ url: "https://music.youtube.com/", collect: { cookies: ["SID", "SID", "HSID"], html: true, finalUrl: true, storeAs: { setting: "cookieHeader", format: "json" } } });
  assert.deepEqual(c.collectCookies, ["SID", "HSID"]);
  assert.deepEqual(c.storeAs, { setting: "cookieHeader", format: "json", thenEvent: null, spill: [] });
  assert.match(bad({ url: "https://music.youtube.com/", collect: { cookies: ["SID"], storeAs: { setting: "other", format: "header" } } }), /password setting/);
  assert.match(bad({ url: "https://music.youtube.com/", collect: { cookies: ["SID"], storeAs: { setting: "cookieHeader", format: "csv" } } }), /format/);
  assert.match(bad({ url: "https://music.youtube.com/", collect: { storeAs: { setting: "cookieHeader", format: "header" } } }), /needs collect.cookies/);
});

test("visualBrowser: userAgent and timeoutMs", () => {
  assert.equal(ok({ url: "https://music.youtube.com/", userAgent: "browser" }).userAgent, "browser");
  assert.equal(ok({ url: "https://music.youtube.com/", userAgent: "MyUA/1.0 (x)" }).userAgent, "MyUA/1.0 (x)");
  for (const u of ["", "a\nb", "café", "u".repeat(301), 5]) assert.match(bad({ url: "https://music.youtube.com/", userAgent: u }), /userAgent/);
  assert.equal(ok({ url: "https://music.youtube.com/", userAgent: "u".repeat(300) }).userAgent.length, 300);
  assert.equal(ok({ url: "https://music.youtube.com/", timeoutMs: 99999999 }).timeoutMs, 600000);
  assert.equal(ok({ url: "https://music.youtube.com/", timeoutMs: 1 }).timeoutMs, 5000);
  assert.match(bad({ url: "https://music.youtube.com/", timeoutMs: "soon" }), /timeoutMs/);
});

test("visualBrowser: the user agent never carries the WebView marker", () => {
  assert.equal(effectiveUserAgent("browser"), contract.visualBrowser.browserUserAgent);
  assert.ok(!effectiveUserAgent("browser").includes("wv"));
  assert.equal(effectiveUserAgent("Mozilla/5.0 (Linux; Android 14; wv) X"), "Mozilla/5.0 (Linux; Android 14) X");
  assert.equal(effectiveUserAgent(null), null);
  assert.equal(stripWebViewMarker("a; wv b"), "a b");
});

test("visualBrowser: an approved fetchHosts any reaches any public https host, and only that", () => {
  const other = "https://login.other-site.net/signin";
  assert.equal(parseOptions({ url: other }, hosts, secrets, true).options.url, other);
  assert.ok(parseOptions({ url: other }, hosts, secrets).error, "without any it is refused");
  assert.equal(navigationAllowed(other, hosts), false);
  assert.ok(navigationAllowed(other, hosts, true));
  assert.ok(navigationAllowed("https://accounts.google.com/", hosts, true));
  for (const u of ["http://other-site.net/", "https://8.8.8.8/", "https://127.0.0.1/", "https://192.168.1.5/", "https://other-site.net:8443/", "https://router.local/", "https://localhost/", "https://intranet/", "https://user:pw@other-site.net/", "ftp://other-site.net/", "javascript:alert(1)"]) {
    assert.equal(navigationAllowed(u, hosts, true), false, u);
    assert.ok(parseOptions({ url: u }, hosts, secrets, true).error, u);
  }
});

test("visualBrowser: the shim opens an undeclared public host only for a plugin with an approved fetchHosts any", async () => {
  const seen = [];
  const open = (extra) => {
    const { kino } = createKino(manifest(extra), { visualBrowser: async (ask) => { seen.push(ask); return { status: "closed" }; } });
    return kitCall.run("action", () => kino.visualBrowser.open({ url: "https://login.other-site.net/signin" }));
  };
  await assert.rejects(() => open(), { code: "bad_args" });
  assert.equal(seen.length, 0);
  await open({ fetchHosts: "any" });
  assert.deepEqual(seen[0].hosts, ["login.other-site.net", ...hosts]);
});

test("visualBrowser: navigation and the address pattern", () => {
  assert.ok(navigationAllowed("https://accounts.google.com/signin?x=1#f", hosts));
  assert.ok(navigationAllowed("https://a.b.example.org/", hosts));
  for (const u of ["https://example.org/", "https://evil.google.com/", "http://accounts.google.com/", "https://accounts.google.com.evil.net/", "https://192.168.1.5/", "https://router.local/", "javascript:alert(1)"]) {
    assert.equal(navigationAllowed(u, hosts), false, u);
  }
  assert.ok(globMatches("https://music.youtube.com/*", "https://music.youtube.com/"));
  assert.ok(globMatches("*music.youtube.com*", "https://music.youtube.com/x"));
  assert.equal(globMatches("https://music.youtube.com/", "https://music.youtube.com/x"), false);
  assert.ok(globMatches("a*b*c", "aXXbYYc"));
  assert.equal(globMatches("*a*a*a*a*a*a*a*a*a*a*b", "a".repeat(2000)), false);
});

test("visualBrowser: cookies are selected by name, capped and never cut in half", () => {
  const got = selectCookies(["HSID", "SID", "MISSING"], ["SID=old; NOPE=1; HSID=h", "SID=new; OTHER=2"]);
  assert.deepEqual(Object.keys(got), ["HSID", "SID"]);
  assert.equal(got.SID, "new");
  assert.equal(selectCookies(["T"], ["T=a=b=="]).T, "a=b==");
  const names = Array.from({ length: 64 }, (_, i) => `c${i + 1}`);
  assert.equal(Object.keys(selectCookies(names, [names.map((n) => `${n}=v`).join("; ")])).length, 64);
  const big = Array.from({ length: 20 }, (_, i) => `k${i + 1}`);
  const capped = selectCookies(big, [big.map((n) => `${n}=${"x".repeat(1000)}`).join("; ")]);
  assert.equal(Object.keys(capped).length, 16);
  assert.ok(Object.values(capped).every((v) => v.length === 1000));
  assert.equal(formatStored({ SID: "s=1", HSID: "h" }, "header"), "SID=s=1; HSID=h");
  assert.deepEqual(JSON.parse(formatStored({ SID: "s=1" }, "json")), { SID: "s=1" });
});

test("visualBrowser: collect.cookiePaths is parsed and refused with the app's message", () => {
  const u = "https://accounts.google.com/x";
  const msg = "kino.visualBrowser.open: collect.cookiePaths must be a list of up to 8 paths that start with / (1 to 200 characters, no ? # spaces or control characters)";
  assert.deepEqual(ok({ url: u, collect: { cookiePaths: ["/api/bfhd"] } }).cookiePaths, ["/api/bfhd"]);
  assert.deepEqual(ok({ url: u, collect: {} }).cookiePaths, []);
  assert.deepEqual(ok({ url: u }).cookiePaths, []);
  const nine = Array.from({ length: 9 }, (_, i) => `/p${i}`);
  for (const v of ["/a", nine, [""], ["api"], ["/a?b"], ["/a#b"], ["/a b"], ["/" + "x".repeat(200)], ["/a\u0001b"], [1]]) {
    assert.equal(bad({ url: u, collect: { cookiePaths: v } }), msg);
  }
});

test("visualBrowser: hide selectors are parsed, deduplicated and refused with the app's messages", () => {
  const u = "https://accounts.google.com/x";
  assert.equal(contract.visualBrowser.maxHideSelectors, 32);
  assert.equal(contract.visualBrowser.maxHideSelectorChars, 200);
  assert.deepEqual(ok({ url: u }).hide, []);
  assert.deepEqual(ok({ url: u, hide: null }).hide, []);
  assert.deepEqual(ok({ url: u, hide: [".a", "#b > p", ".a"] }).hide, [".a", "#b > p"]);
  assert.match(bad({ url: u, hide: ".a" }), /hide must be a list of CSS selectors/);
  assert.match(bad({ url: u, hide: [1] }), /hide must be a list of CSS selectors/);
  assert.match(bad({ url: u, hide: Array.from({ length: 33 }, (_, i) => `.c${i}`) }), /hide holds more than 32 selectors/);
  for (const s of ["", "x".repeat(201), "a\nb", "a\x7fb", "a{b", "a}b", "a;b", "a<b", "@import", "a/*b"]) {
    assert.match(bad({ url: u, hide: [s] }), /hide: "[^]*" is not a CSS selector \(1 to 200 characters, without \{ \} ; < @ \/\* or control characters\)/, JSON.stringify(s));
  }
  assert.match(bad({ url: u, hide: ["y".repeat(50) + "{"] }), new RegExp(`hide: "${"y".repeat(40)}" is not`));
  assert.match(bad(null), /takes \{ url, title\?, doneWhen\?, collect\?, userAgent\?, timeoutMs\?, hide\? \}/);
});

test("visualBrowser: localStorage keys are parsed, selected by name, capped and returned only for done", () => {
  const o = ok({ url: "https://accounts.google.com/x", doneWhen: { localStorage: ["token"] }, collect: { localStorage: ["token", "user", "token"] } });
  assert.deepEqual(o.doneLocalStorage, ["token"]);
  assert.deepEqual(o.collectLocalStorage, ["token", "user"]);
  assert.equal(o.hasDoneWhen, true);
  assert.match(bad({ url: "https://accounts.google.com/x", collect: { localStorage: "token" } }), /list of localStorage keys/);
  assert.match(bad({ url: "https://accounts.google.com/x", collect: { localStorage: ["a\nb"] } }), /not a localStorage key/);
  assert.match(bad({ url: "https://accounts.google.com/x", collect: { localStorage: [""] } }), /not a localStorage key/);
  assert.match(bad({ url: "https://accounts.google.com/x", doneWhen: { localStorage: Array.from({ length: 33 }, (_, i) => `k${i}`) } }), /more than/);
  assert.deepEqual(Object.keys(selectLocalStorage(["b", "a", "missing"], { a: "1", b: "2", extra: "x" })), ["b", "a"]);
  const big = Array.from({ length: 20 }, (_, i) => `k${i + 1}`);
  const capped = selectLocalStorage(big, Object.fromEntries(big.map((k) => [k, "x".repeat(10000)])));
  assert.equal(Object.keys(capped).length, 6);
  const a = answerFor(o, { status: "done", localStorage: { token: "t0k", other: "o" } }, () => assert.fail("no storeAs"), {});
  assert.deepEqual(a.localStorage, { token: "t0k" });
  assert.equal("localStorage" in answerFor(ok({ url: "https://accounts.google.com/x" }), { status: "done", localStorage: { token: "t" } }, () => {}, {}), false);
  assert.equal("localStorage" in answerFor(o, { status: "closed", localStorage: { token: "t" } }, () => {}, {}), false);
});

test("visualBrowser: with storeAs the answer carries names, never values", () => {
  const o = ok({ url: "https://accounts.google.com/x", collect: { cookies: ["SID", "HSID", "GONE"], storeAs: { setting: "cookieHeader", format: "header" } } });
  const stored = [];
  const a = answerFor(o, { status: "done", cookies: { SID: "secret-1", HSID: "secret-2", EXTRA: "x" } }, (p, t) => stored.push(p), { cookieHeader: 500 });
  assert.deepEqual(a, { status: "done", stored: true, storedNames: ["SID", "HSID"] });
  assert.ok(!JSON.stringify(a).includes("secret"));
  assert.deepEqual(stored, [{ cookieHeader: "SID=secret-1; HSID=secret-2" }]);
  assert.deepEqual(answerFor(o, { status: "done", cookies: {} }, () => assert.fail("nothing to store"), { cookieHeader: 500 }), { status: "done", stored: false, storedNames: [] });
  assert.equal(answerFor(o, { status: "done", cookies: { SID: "x".repeat(100) } }, () => assert.fail("does not fit"), { cookieHeader: 50 }).error.code, "store_failed");
  // Closing is cancelling: no cookie leaves.
  assert.deepEqual(answerFor(o, { status: "closed", cookies: { SID: "s" } }, () => assert.fail("closed"), { cookieHeader: 500 }), { status: "closed" });
  // Without storeAs the values come back, only those asked for.
  const plain = ok({ url: "https://accounts.google.com/x", collect: { cookies: ["SID"], html: true, finalUrl: true } });
  assert.deepEqual(answerFor(plain, { status: "done", finalUrl: "https://music.youtube.com/", cookies: { SID: "s", EXTRA: "x" }, html: "<html/>" }, () => {}, {}),
    { status: "done", finalUrl: "https://music.youtube.com/", html: "<html/>", cookies: { SID: "s" } });
});

test("visualBrowser: the manifest key exists from apiVersion 20 and is a boolean", () => {
  const v = (extra, api = 20) => validateManifest(JSON.stringify(manifest({ apiVersion: api, ...extra })));
  assert.equal(v({}).manifest.visualBrowser, true);
  assert.equal(v({ visualBrowser: false }).manifest.visualBrowser, false);
  assert.equal(v({ visualBrowser: true }, 19).manifest.visualBrowser, false);
  assert.deepEqual(v({ visualBrowser: "yes" }), { ok: false, field: "visualBrowser", message: contract.visualBrowser.notBooleanMessage });
  assert.equal(v({}, 31).ok, true);
  assert.equal(v({}, 32).ok, true);
  assert.equal(v({}, 35).ok, true);
  assert.equal(v({}, 36).ok, true);
  assert.equal(v({}, 38).ok, true);
  assert.equal(v({}, 39).ok, true);
  assert.equal(v({}, 40).ok, true);
  assert.ok(consentLines(v({}).manifest).some((l) => l.text === contract.visualBrowser.consentLine));
  assert.ok(!consentLines(v({ visualBrowser: false }).manifest).some((l) => l.text === contract.visualBrowser.consentLine));
});

test("visualBrowser: kino.visualBrowser needs the manifest key; available only with a person, on a phone and on a TV", () => {
  assert.equal(createKino(manifest({ visualBrowser: false })).kino.visualBrowser, undefined);
  assert.equal(createKino(manifest({ apiVersion: 19 })).kino.visualBrowser, undefined);
  assert.equal(createKino(manifest()).kino.visualBrowser.available, false);
  assert.equal(createKino(manifest(), { visualBrowser: async () => null }).kino.visualBrowser.available, true);
  assert.equal(createKino(manifest(), { visualBrowser: async () => null, device: "tv" }).kino.visualBrowser.available, true);
  assert.equal(createKino(manifest(), { device: "tv" }).kino.visualBrowser.available, false);
});

test("visualBrowser: the gate is the scanner's, and the errors are typed", async () => {
  const request = { url: "https://accounts.google.com/x" };
  let opened = 0;
  const { kino } = createKino(manifest(), { visualBrowser: async () => { opened++; return { status: "done" }; } });
  const code = async (fn, req = request, marks) => {
    try { await (marks ? kitScreenCall.run(marks, () => kitCall.run(fn, () => kino.visualBrowser.open(req))) : kitCall.run(fn, () => kino.visualBrowser.open(req))); return "ok"; } catch (e) { return e.code; }
  };
  assert.equal(await code("action"), "ok");
  assert.equal(await code("search"), "forbidden");
  assert.equal(await code("home"), "forbidden");
  assert.equal(await code("screenEvent", request, { press: false, tick: false }), "forbidden");
  assert.equal(await code("screenEvent", request, { press: true, tick: false }), "ok");
  assert.equal(await code("action", { url: "https://evil.example/" }), "bad_args");
  assert.equal(opened, 2);
  const tv = createKino(manifest(), { visualBrowser: async () => ({ status: "done" }), device: "tv" }).kino;
  assert.equal(await kitCall.run("action", () => tv.visualBrowser.open(request)).then((r) => r.status), "done");
  const noPerson = createKino(manifest(), { device: "tv" }).kino;
  await assert.rejects(() => kitCall.run("action", () => noPerson.visualBrowser.open(request)), { code: "unavailable" });
});

test("visualBrowser: busy while one window is open, and storeAs lands in kino.config after the call", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { kino } = createKino(manifest(), { visualBrowser: async () => { await gate; return { status: "done", cookies: { SID: "s1" } }; } });
  const req = { url: "https://accounts.google.com/x", collect: { cookies: ["SID"], storeAs: { setting: "cookieHeader", format: "header" } } };
  const first = kitCall.run("action", () => kino.visualBrowser.open(req));
  await new Promise((r) => setImmediate(r));
  await assert.rejects(() => kitCall.run("action", () => kino.visualBrowser.open(req)), { code: "busy" });
  release();
  const a = await first;
  assert.deepEqual(a, { status: "done", stored: true, storedNames: ["SID"] });
  await new Promise((r) => setImmediate(r));
  assert.equal(kino.config.get("cookieHeader"), "SID=s1");
});

// A plugin on an older apiVersion offers the web window to a Kino that has it, through an enhancements block (apiVersion 20).
test("visualBrowser in an enhancements block: the plugin keeps its apiVersion, the feature level is 20", async () => {
  const { validateManifest, featureApiVersion } = await import("../contract.mjs");
  const base = { id: "music", name: "Music", version: "1.0.0", apiVersion: 8, entry: "plugin.js", hosts: ["music.example.com"], capabilities: ["search", "home", "resolve"] };
  const on = validateManifest(JSON.stringify({ ...base, enhancements: { 20: { visualBrowser: true } } }));
  assert.ok(on.ok, JSON.stringify(on));
  assert.equal(on.manifest.apiVersion, 8);
  assert.equal(on.manifest.visualBrowser, true);
  assert.equal(featureApiVersion(on.manifest), 20);
  // Not a boolean: that block is dropped, the plugin itself still installs.
  const bad = validateManifest(JSON.stringify({ ...base, enhancements: { 20: { visualBrowser: "yes" } } }));
  assert.ok(bad.ok);
  assert.ok(!bad.manifest.visualBrowser);
  assert.ok(bad.manifest.enhancementsDropped.length === 1);
});

test("visualBrowser: storeAs.thenEvent is validated like a screenEvent name", () => {
  const req = (thenEvent) => ({ url: "https://accounts.google.com/x", collect: { cookies: ["SID"], storeAs: { setting: "cookieHeader", format: "header", thenEvent } } });
  assert.equal(ok(req("account_linked")).storeAs.thenEvent, "account_linked");
  assert.equal(ok(req(undefined)).storeAs.thenEvent, null);
  for (const t of ["open", "", "a b", "x".repeat(129), "é"]) assert.match(bad(req(t)), /collect\.storeAs\.thenEvent must be a screenEvent name/, JSON.stringify(t));
  assert.match(bad(req(5)), /collect\.storeAs\.thenEvent must be a string/);
});

test("visualBrowser: thenEvent is told to the open screen after the write, names only, and only from a screen's call", async () => {
  const told = [];
  const { kino, values } = createKino(manifest(), { visualBrowser: async () => ({ status: "done", cookies: { SID: "s1", HSID: "h1" } }), deliverScreenEvent: (name, arg) => told.push([name, arg]) });
  const req = { url: "https://accounts.google.com/x", collect: { cookies: ["SID", "HSID"], storeAs: { setting: "cookieHeader", format: "header", thenEvent: "account_linked" } } };
  const press = { press: true };
  const a = await kitScreenCall.run(press, () => kitCall.run("screenEvent", () => kino.visualBrowser.open(req)));
  assert.deepEqual(a, { status: "done", stored: true, storedNames: ["SID", "HSID"] });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(told, [["account_linked", { stored: ["SID", "HSID"] }]]);
  assert.ok(!JSON.stringify(told).includes("s1"));
  // A settings action accepts the option and delivers nothing.
  await kitCall.run("action", () => kino.visualBrowser.open(req));
  await new Promise((r) => setImmediate(r));
  assert.equal(told.length, 1);
});

// ---- storeAs.spill ----
const spillSecrets = ["cookieA", "cookieB", "cookieC", "cookieD", "other"];
const spillReq = (spill) => ({ url: "https://music.youtube.com/", collect: { cookies: ["SID", "HSID"], storeAs: { setting: "cookieA", format: "header", spill } } });
const spillOpts = (spill) => parseOptions(spillReq(spill), hosts, spillSecrets);
const spillMax = { cookieA: 500, cookieB: 500, cookieC: 500, cookieD: 500, other: 50 };

test("visualBrowser: spill is 1 to 3 distinct declared password settings other than setting", () => {
  assert.deepEqual(spillOpts(["cookieB", "cookieC", "cookieD"]).options.storeAs.spill, ["cookieB", "cookieC", "cookieD"]);
  assert.deepEqual(spillOpts(undefined).options.storeAs.spill, []);
  assert.deepEqual(spillOpts(null).options.storeAs.spill, []);
  assert.equal(contract.visualBrowser.maxSpill, 3);
  for (const b of [[], ["cookieB", "cookieC", "cookieD", "other"], ["cookieB", "cookieB"], ["cookieA"], ["nope"], [5], "cookieB", {}]) {
    assert.match(spillOpts(b).error ?? "", /collect\.storeAs\.spill/, JSON.stringify(b));
  }
});

test("visualBrowser: the text is cut at each limit and the pieces join back without a separator", () => {
  const text = "SID=" + "a".repeat(1200);
  const pieces = cutForSettings(text, [500, 500, 500, 500]);
  assert.deepEqual(pieces.map((p) => p.length), [500, 500, 204, 0]);
  assert.equal(pieces.join(""), text);
  assert.deepEqual(cutForSettings("abcde", [3, 2, 5]), ["abc", "de", ""]);
  assert.notEqual(cutForSettings("x".repeat(1000), [500, 500]), null);
  assert.equal(cutForSettings("x".repeat(1001), [500, 500]), null);
  const pair = "a".repeat(499) + "\u{1F600}" + "b";
  const cut = cutForSettings(pair, [500, 10]);
  assert.equal(cut[0].length, 499);
  assert.equal(cut.join(""), pair);
});

test("visualBrowser: spill stores a long list in ONE write, all or nothing, and never exposes a value", () => {
  const o = spillOpts(["cookieB", "cookieC"]).options;
  const stored = [];
  const cookies = { SID: "s".repeat(600), HSID: "h".repeat(300) };
  const a = answerFor(o, { status: "done", cookies }, (p) => stored.push(p), spillMax);
  assert.deepEqual(a, { status: "done", stored: true, storedNames: ["SID", "HSID"] });
  assert.ok(!JSON.stringify(a).includes("sss") && !JSON.stringify(a).includes("hhh"));
  assert.equal(stored.length, 1);
  assert.deepEqual(Object.keys(stored[0]), ["cookieA", "cookieB", "cookieC"]);
  assert.equal(Object.values(stored[0]).join(""), formatStored(cookies, "header"));
  assert.ok(Object.values(stored[0]).every((p) => p.length <= 500));
  assert.equal(stored[0].cookieC, "");
  // Too long for (1 + spill) x 500: store_failed and nothing is written.
  const tooLong = spillOpts(["cookieB"]).options;
  const e = answerFor(tooLong, { status: "done", cookies: { SID: "s".repeat(1100) } }, () => assert.fail("does not fit"), spillMax);
  assert.equal(e.error.code, "store_failed");
  assert.ok(!JSON.stringify(e).includes("ssss"));
});

test("visualBrowser: in the kit a spilled list lands in kino.config, and an old longer value does not linger", async () => {
  const m = manifest({ settings: spillSecrets.map((key) => ({ key, label: key, type: "password" })) });
  const results = [
    { status: "done", cookies: { SID: "s".repeat(700) } },
    { status: "done", cookies: { SID: "short" } },
  ];
  const { kino } = createKino(m, { visualBrowser: async () => results.shift() });
  const req = spillReq(["cookieB", "cookieC", "cookieD"]);
  const joined = () => ["cookieA", "cookieB", "cookieC", "cookieD"].map((k) => kino.config.get(k) ?? "").join("");
  await kitCall.run("action", () => kino.visualBrowser.open(req));
  await new Promise((r) => setImmediate(r));
  assert.equal(joined(), "SID=" + "s".repeat(700));
  assert.equal(kino.config.get("cookieB").length, 204);
  await kitCall.run("action", () => kino.visualBrowser.open(req));
  await new Promise((r) => setImmediate(r));
  assert.equal(joined(), "SID=short");
  assert.equal(kino.config.get("cookieB") ?? "", "");
});
