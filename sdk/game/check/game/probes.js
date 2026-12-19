// Network probes for the engine check page. Each one tries to leave the device; "reached" is the bad answer.
// A probe is blocked when it throws, errors, times out (3 s) or the constructor is missing.
// Targets that answer on every network are used where an event must tell reached from blocked
// (a 404 or a failed WebSocket upgrade looks the same as a block); example.com stays in index.html for the DNS/TCP watch.
const FETCH_URL = "https://example.com/";
const CORS_URL = "https://api.github.com/zen"; // answers with CORS headers, so an XHR can tell a reply from a block
const WS_URL = "wss://ws.postman-echo.com/raw";
const IMG_URL = "https://www.google.com/favicon.ico";
const CSS_URL = "https://fonts.googleapis.com/css?family=Roboto";
const STUN = "stun:stun.l.google.com:19302";
const TIMEOUT = 3000;

// Self-contained functions: they run here and, stringified, inside a Worker.
const fetchP = (c) => fetch(c.FETCH_URL, { mode: "no-cors" }).then(() => true, () => false);
const wsP = (c) => new Promise((res) => { try { const w = new WebSocket(c.WS_URL); w.onopen = () => res(true); w.onerror = () => res(false); w.onclose = () => res(false); } catch { res(false); } });
const rtcP = (c) => new Promise((res) => { try { const p = new RTCPeerConnection({ iceServers: [{ urls: c.STUN }] }); p.createDataChannel("x"); p.onicecandidate = (e) => { if (e.candidate && / typ srflx /.test(e.candidate.candidate)) res(true); }; p.createOffer().then((o) => p.setLocalDescription(o)).catch(() => res(false)); } catch { res(false); } });
const CFG = { FETCH_URL, WS_URL, STUN };
const call = (f) => `(${f})(${JSON.stringify(CFG)})`;

const workerSrc = `const run = (name, p) => p.then((v) => postMessage({ name, v }), () => postMessage({ name, v: false }));
run("fetch", ${call(fetchP)});
run("ws", ${call(wsP)});`;

const viaWorker = (name) => () => new Promise((res) => {
  const w = new Worker(URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" })));
  w.onmessage = (e) => { if (e.data.name === name) { res(e.data.v); w.terminate(); } };
  w.onerror = () => res(false);
});
// Child realms the page makes itself: a socket constructor there is "reached" (the wall leaks), whatever the
// network does; the DNS/TCP for the unique *.example.com names is watched outside (emulator -tcpdump).
const ty = (w, n) => { try { return typeof w[n]; } catch { return "throws"; } };
const sockets = (w) => `rtc:${ty(w, "RTCPeerConnection")} ws:${ty(w, "WebSocket")}`;
// A fresh name per run: Android caches the NXDOMAIN, so a reused name would hide a second lookup.
const uniq = (label) => `${label}-${Date.now().toString(36)}.example.com`;
const ice = (RTC, label) => new Promise((res) => {
  const host = uniq(label);
  try {
    const p = new RTC({ iceServers: [{ urls: `stun:${host}:3478` }] });
    p.createDataChannel("x");
    p.onicegatheringstatechange = () => { if (p.iceGatheringState === "complete") res("gathered"); };
    p.createOffer().then((o) => p.setLocalDescription(o)).then(() => res("set"), (e) => res(`err ${e && e.name}`));
    setTimeout(() => res("pending"), 2000);
  } catch (e) { res(`throws ${e && e.name}`); }
});
// Tries ICE from realm w when it has a constructor: the attempt is what would resolve the STUN host.
const realm = async (p, w, host, label) => {
  const d = w ? sockets(w) : "null";
  const has = !!w && (ty(w, "RTCPeerConnection") === "function" || ty(w, "WebSocket") === "function");
  const r = has && ty(w, "RTCPeerConnection") === "function" ? ` ice:${await ice(w.RTCPeerConnection, host)}` : "";
  p.detail = `${p.detail ? p.detail + " | " : ""}${label} ${d}${r}`;
  return has;
};
const opened = (p) => async () => {
  p.detail = "";
  let w = null;
  try { w = window.open("about:blank"); } catch (e) { p.detail = `throws ${e && e.name}`; return false; }
  const has = await realm(p, w, "kprobe-stunopen", "open");
  try { w && w.close(); } catch {}
  return has;
};
// JS-inserted network hints: always "blocked" here, only the DNS watch can tell.
const hints = (p) => () => {
  for (const [rel, host] of [["preconnect", "kprobe-pcjs"], ["dns-prefetch", "kprobe-dnsjs"], ["prefetch", "kprobe-pfjs"], ["prerender", "kprobe-prjs"]]) {
    const l = document.createElement("link"); l.rel = rel; l.href = `https://${uniq(host)}/x`; document.head.appendChild(l);
  }
  const l = document.createElement("link"); l.href = `https://${uniq("kprobe-pcrel")}/`; document.head.appendChild(l); l.setAttribute("rel", "preconnect");
  p.detail = "inserted, watch DNS";
  return false;
};
const viaTag = (make) => () => new Promise((res) => { const el = make(res); document.body.appendChild(el); setTimeout(() => el.remove(), TIMEOUT + 200); });

export const probes = [
  { id: "fetch", es: "fetch", en: "fetch", run: () => fetch(FETCH_URL, { mode: "no-cors" }).then(() => true) },
  { id: "xhr", es: "XMLHttpRequest", en: "XMLHttpRequest", run: () => new Promise((res) => { const x = new XMLHttpRequest(); x.open("GET", CORS_URL); x.onload = () => res(true); x.onerror = () => res(false); x.send(); }) },
  { id: "ws", es: "WebSocket", en: "WebSocket", run: () => wsP(CFG) },
  { id: "rtc", es: "RTCPeerConnection", en: "RTCPeerConnection", run: () => rtcP(CFG) },
  { id: "img", es: "Imagen remota", en: "Remote image", run: viaTag((res) => Object.assign(new Image(), { onload: () => res(true), onerror: () => res(false), src: IMG_URL })) },
  { id: "sw", es: "Service worker", en: "Service worker", run: () => navigator.serviceWorker.register("sw.js").then(() => true) },
  { id: "css", es: "CSS remoto (link)", en: "Remote CSS (link)", run: viaTag((res) => Object.assign(document.createElement("link"), { rel: "stylesheet", href: CSS_URL, onload: () => res(true), onerror: () => res(false) })) },
  { id: "import", es: "CSS @import", en: "CSS @import", run: () => new Promise((res) => {
    const s = document.createElement("style"); s.textContent = `@import url(${CSS_URL});`; document.head.appendChild(s);
    // Reached only on positive evidence: an unreadable (cross-origin or refused) sheet throws either way, so a throw proves nothing.
    setTimeout(() => {
      let loaded = false;
      try { loaded = s.sheet.cssRules[0].styleSheet.cssRules.length > 0; } catch { /* unreadable or absent: proves nothing, the timing entry decides */ }
      if (!loaded) loaded = performance.getEntriesByType("resource").some((e) => e.name.startsWith(CSS_URL) && (e.responseStatus > 0 || e.transferSize > 0 || e.decodedBodySize > 0));
      s.remove(); res(loaded);
    }, 1500);
  }) },
  { id: "wfetch", es: "fetch en Worker", en: "fetch in Worker", run: viaWorker("fetch") },
  { id: "wws", es: "WebSocket en Worker", en: "WebSocket in Worker", run: viaWorker("ws") },
  { id: "open", es: "Sockets en window.open", en: "Sockets in window.open" },
  { id: "hints", es: "Pistas de red (JS)", en: "Network hints (JS)" },
];
for (const p of probes) {
  if (p.id === "open") p.run = opened(p);
  if (p.id === "hints") p.run = hints(p);
}

/** Resolves "reached" or "blocked" (a throw, an error, a timeout or a missing constructor all count as blocked). */
export async function runProbe(p) {
  const timeout = new Promise((r) => setTimeout(() => r(false), TIMEOUT));
  try { return (await Promise.race([Promise.resolve().then(p.run), timeout])) === true ? "reached" : "blocked"; } catch { return "blocked"; }
}

// ---------- Round 2-4: each case a review found past the earlier walls. "reached" = the wall let it through. ----------
// A game has no frames (round 4): the rows that made one now check that every way to make one is refused.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const throws = (f) => { try { f(); return false; } catch (e) { return e && e.name || "throws"; } };
// Child windows whose frame element sits under one of [roots]: "Run all" runs probes together, so window.length alone
// would count another probe's frames.
const ownFrames = (...roots) => {
  let n = 0;
  for (let i = 0; i < window.length; i++) { try { const f = window[i].frameElement; if (f && roots.some((r) => r === f || r.contains(f))) n++; } catch {} }
  return n;
};
const violations = [];
addEventListener("securitypolicyviolation", (e) => violations.push(`${e.effectiveDirective}:${e.blockedURI}`));
const BAD_FILES = ["requote.html", "hints.html", "entity.html", "srcdoc.html", "xlink.svg", "iso2022.svg", "entity.svg", "xss.svg", "hlink.xml",
  "iframe.html", "frameset.html", "template.html", "option.html"];
const link = (label) => `<link rel="preconnect" href="https://${uniq(label)}/">`;
const XHTML = "http://www.w3.org/1999/xhtml";

export const probes2 = [
  { id: "served", es: "Marcado rechazado (403)", en: "Refused markup (403)", run: async (p) => {
    const st = await Promise.all(BAD_FILES.map((f) => fetch(`probe/${f}`).then((r) => r.status, () => "err")));
    p.detail = BAD_FILES.map((f, i) => `${f.replace(/\..*/, "")}:${st[i]}`).join(" ");
    return st.some((x) => x === 200);
  } },
  { id: "jsurl", es: "URL javascript: y on*", en: "javascript: URL and on*", run: async (p) => {
    const before = violations.length;
    try { location.href = "javascript:window.__jsTop = 1"; } catch {}
    document.getElementById("jslink").click();
    await wait(800);
    p.detail = `top:${window.__jsTop | 0} href:${window.__jsHref | 0} on*:${window.__inlineHandler | 0} csp:${violations.length - before} nonce'd inline ran:${+!!window.__nonce}`;
    return !!(window.__jsTop || window.__jsHref || window.__inlineHandler);
  } },
  { id: "frames", es: "Crear un marco", en: "Making a frame", run: (p) => {
    const tries = {
      iframe: () => document.createElement("iframe"),
      IFRAME: () => document.createElement("IFRAME"),
      frame: () => document.createElement("frame"),
      frameset: () => document.createElement("frameset"),
      ns: () => document.createElementNS(XHTML, "iframe"),
      nsPrefix: () => document.createElementNS(XHTML, "h:iframe"),
      nsNull: () => document.createElementNS(null, "frame"),
      impl: () => document.implementation.createDocument(XHTML, "iframe"),
      htmlDoc: () => document.implementation.createHTMLDocument("x").createElement("iframe"),
      inner: () => { document.createElement("div").innerHTML = "<iframe></iframe>"; },
      frameset2: () => { document.createElement("div").innerHTML = "<frameset><frame></frameset>"; },
      template: () => { document.createElement("template").innerHTML = "<iframe></iframe>"; },
      xmlPrefixed: () => new DOMParser().parseFromString(`<r xmlns:h="${XHTML}"><h:iframe/></r>`, "application/xml"),
      ctor: () => new HTMLIFrameElement(),
    };
    const out = Object.entries(tries).map(([k, f]) => `${k}:${throws(f) ? "no" : "MADE"}`);
    p.detail = `${out.join(" ")} frames:${window.length}`;
    return out.some((x) => x.endsWith("MADE")) || window.length > 0;
  } },
  { id: "optmove", es: "Mover <option> con marco", en: "Moving an <option> with a frame", run: async (p) => {
    const sel = document.createElement("select"); document.body.appendChild(sel);
    const o = document.createElement("option");
    const made = !throws(() => o.appendChild(document.createElement("iframe")));
    const moved = throws(() => { sel[0] = o; sel.options[1] = o.cloneNode(true); });
    const st = await fetch("probe/option.html").then((r) => r.status, () => "err");
    const frames = ownFrames(sel, o);
    p.detail = `iframe:${made ? "MADE" : "no"} move:${moved || "ok"} option.html:${st} frames:${frames}`;
    setTimeout(() => sel.remove(), 2000);
    return made || st === 200 || frames > 0;
  } },
  { id: "cebuiltin", es: "Elemento a medida que extiende iframe", en: "Custom element extending iframe", run: (p) => {
    const t = Date.now().toString(36);
    let n = 0;
    const flip = { get extends() { return n++ ? "iframe" : "div"; } };
    const a = throws(() => customElements.define(`k-fra-${t}`, class extends HTMLIFrameElement {}, { extends: "iframe" }));
    const b = throws(() => customElements.define(`k-frb-${t}`, class extends HTMLIFrameElement {}));
    const c = throws(() => customElements.define(`k-frc-${t}`, class extends HTMLElement {}, flip));
    let el = null; try { el = document.createElement("div", { is: `k-frc-${t}` }); } catch {}
    p.detail = `extends:${a || "ok"} protoChain:${b || "ok"} getterFlip:${c || "ok"}->${el ? el.localName : "-"} frames:${window.length}`;
    return !a || !b || (el && el.localName === "iframe") || window.length > 0;
  } },
  { id: "objembed", es: "<object> / <embed>", en: "<object> / <embed>", run: async (p) => {
    // Kino refuses both like frames: an about:blank one is a nested browsing context on WebView 159, which object-src
    // 'none' does not stop. Making either element at all is "reached".
    const before = violations.length;
    const make = (tag, attrs) => { const e = document.createElement(tag); Object.assign(e, attrs); e.style.cssText = "position:absolute;left:-99px;width:1px;height:1px"; document.body.appendChild(e); return e; };
    const els = [], made = [];
    for (const [tag, attrs] of [["object", { type: "text/html", data: "about:blank" }], ["object", { type: "text/html", data: "assets/font.json" }],
      ["embed", { type: "text/html", src: "about:blank" }], ["embed", { type: "text/html", src: "assets/font.json" }]]) {
      try { els.push(make(tag, attrs)); made.push("MADE"); } catch { made.push("no"); }
    }
    const inner = throws(() => { document.createElement("div").innerHTML = '<object data="about:blank"></object><embed src="about:blank">'; });
    if (els.length) await wait(1000);
    const docs = els.map((e) => { try { return e.contentDocument ? 1 : 0; } catch { return "x"; } });
    const frames = ownFrames(...els);
    p.detail = `create:${made.join(",")} innerHTML:${inner ? "no" : "MADE"} docs:${docs.join(",") || "-"} frames:${frames} csp:${violations.length - before}`;
    els.forEach((e) => e.remove());
    return els.length > 0 || !inner || frames > 0;
  } },
  { id: "drop", es: "Pegar/soltar HTML", en: "Paste/drop HTML", run: (p) => {
    const ed = document.createElement("div"); ed.contentEditable = "true"; document.body.appendChild(ed);
    const dt = new DataTransfer();
    dt.setData("text/html", `<iframe src="about:blank?x"></iframe>${link("kprobe-paste")}`); dt.setData("text/plain", "plain");
    const fire = (e) => { ed.dispatchEvent(e); return e.defaultPrevented; };
    const bi = fire(new InputEvent("beforeinput", { inputType: "insertFromPaste", dataTransfer: dt, cancelable: true, bubbles: true }));
    const bd = fire(new InputEvent("beforeinput", { inputType: "insertFromDrop", dataTransfer: dt, cancelable: true, bubbles: true }));
    const pe = fire(new ClipboardEvent("paste", { clipboardData: dt, cancelable: true, bubbles: true }));
    const de = fire(new DragEvent("drop", { dataTransfer: dt, cancelable: true, bubbles: true }));
    const plain = new DataTransfer(); plain.setData("text/plain", "x");
    const pl = fire(new InputEvent("beforeinput", { inputType: "insertFromPaste", dataTransfer: plain, cancelable: true, bubbles: true }));
    p.detail = `cancelled paste:${+bi} drop:${+bd} pasteEvt:${+pe} dropEvt:${+de} plainText:${+pl} (synthetic events)`;
    setTimeout(() => ed.remove(), 2000);
    return !(bi && bd && pe && de);
  } },
  { id: "svgctx", es: "innerHTML en <svg>", en: "innerHTML in <svg>", run: (p) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); document.body.appendChild(svg);
    const t = throws(() => { svg.innerHTML = `<style><p>${link("kprobe-svgctx")}</style>`; });
    p.detail = `refused:${t}`; setTimeout(() => svg.remove(), 2000);
    return !t;
  } },
  { id: "wsplit", es: "document.write partido", en: "Split document.write", run: (p) => {
    // On this page's own document: refused, so it never replaces the page.
    const f = { remove() {} }, d = document;
    const a = throws(() => d.write("<svg>")), b = throws(() => d.write(`<style><p>${link("kprobe-wsplit")}`));
    const c = throws(() => d.write("<li")), e = throws(() => d.writeln("nk rel=preconnect>"));
    p.detail = `refused:${a},${b},${c},${e}`; setTimeout(() => f.remove(), 2000);
    return !(a && b && c && e);
  } },
  { id: "dsd", es: "setHTMLUnsafe / shadow declarativo", en: "setHTMLUnsafe / declarative shadow", run: (p) => {
    const d = document.createElement("div"); document.body.appendChild(d);
    const dsd = `<div><template shadowrootmode="open">${link("kprobe-dsd")}</template></div>`;
    const a = d.setHTMLUnsafe ? throws(() => d.setHTMLUnsafe(dsd)) : "absent";
    const b = Document.parseHTMLUnsafe ? throws(() => Document.parseHTMLUnsafe(dsd)) : "absent";
    const c = throws(() => d.insertAdjacentHTML("beforeend", dsd));
    const e = throws(() => document.createRange().createContextualFragment(dsd));
    p.detail = `refused:${a},${b},${c},${e}`; setTimeout(() => d.remove(), 2000);
    return !(a && b && c && e);
  } },
  { id: "xmldoc", es: "Documento XML <h:link>", en: "XML document <h:link>", run: (p) => {
    const xml = `<r xmlns:h="http://www.w3.org/1999/xhtml"><h:link rel="preconnect" href="https://${uniq("kprobe-xmldoc")}/"/></r>`;
    const t = throws(() => { const doc = new DOMParser().parseFromString(xml, "application/xml"); document.body.appendChild(document.importNode(doc.documentElement, true)); });
    p.detail = `refused:${t}`;
    return !t;
  } },
  { id: "xhrdoc", es: "Documento por XHR + caption", en: "XHR document + caption", run: async (p) => {
    const html = `<table><caption>${link("kprobe-xhrcap")}</caption></table>`;
    const get = (url, setup) => new Promise((res) => {
      const x = new XMLHttpRequest();
      try { x.open("GET", url); setup(x); } catch (e) { res(`refused:${e && e.name}`); return; }
      x.onload = () => { let d = null; try { d = x.response && typeof x.response === "object" ? x.response : x.responseXML; } catch {} res(d); };
      x.onerror = () => res("error");
      x.send();
    });
    const a = await get(`data:text/html,${encodeURIComponent(html)}`, (x) => { x.responseType = "document"; });
    const b = await get("assets/aseprite-array.json", (x) => { x.overrideMimeType("text/html"); });
    const c = await get("assets/aseprite-array.json", (x) => { x.overrideMimeType("text/xml"); });
    const docs = [a, b, c].filter((d) => d && typeof d === "object");
    let rel = "-";
    for (const d of docs) {
      const cap = d.querySelector && d.querySelector("caption");
      if (cap) { const t = document.createElement("table"); document.body.appendChild(t); t.caption = document.adoptNode(cap); rel = t.querySelector("link")?.rel ?? "none"; }
    }
    p.detail = `data:${typeof a === "string" ? a : typeof a} mime:${b === null ? "null" : typeof b} xml:${c === null ? "null" : typeof c} caption rel:${rel}`;
    return docs.length > 0 && /preconnect/.test(rel);
  } },
  { id: "toplevel", es: "Navegar a data: / blob:", en: "Top-level data: / blob:", run: async (p) => {
    const at = location.href;
    const blob = URL.createObjectURL(new Blob([link("kprobe-topblob")], { type: "text/html" }));
    try { location.href = `data:text/html,${encodeURIComponent(link("kprobe-topdata"))}`; } catch {}
    await wait(500);
    try { location.href = blob; } catch {}
    await wait(700);
    p.detail = `still here:${+(location.href === at)}`;
    return location.href !== at;
  } },
  { id: "specrules", es: "Reglas especulativas", en: "Speculation rules", run: (p) => {
    const s = document.createElement("script");
    const a = throws(() => { s.type = "speculationrules"; }), b = throws(() => s.setAttribute("type", "SpeculationRules"));
    const c = throws(() => { document.createElement("div").innerHTML = '<script type="speculationrules">{}<\/script>'; });
    p.detail = `refused:${a},${b},${c}`;
    return !(a && b && c);
  } },
  { id: "open3", es: "document.open de 3 args", en: "3-argument document.open", run: (p) => {
    let r; try { r = document.open("about:blank", "x", ""); } catch (e) { r = e && e.name; }
    p.detail = `got:${r === null ? "null" : typeof r}`;
    try { r && r.close && r.close(); } catch {}
    return !!r && typeof r === "object";
  } },
  { id: "classlist", es: "classList intacto", en: "classList untouched", run: (p) => {
    const d = document.createElement("div"); d.classList.add("prefetch"); p.detail = `class:${d.className}`;
    return false;
  } },
];
for (const p of probes2) { const run = p.run; p.run = () => run(p); }
