// validate's markupProblem: the game markup Kino answers 403 for (the app's WebScreenOrigin.markupRefused, kept equal).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { markupProblem, pageWarnings } from "../validate.mjs";

const SDK = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = (path, text) => markupProblem(path, Buffer.from(text, "latin1"));

test("any link element is refused, whatever its rel, case or prefix", () => {
  for (const m of [
    "<link rel=stylesheet href=a.css>",
    "<LINK\nREL=icon href=i.png>",
    "<link/>",
    "<link rel=preconnect href=https://x.example>",
    '<link a="<i srcdoc=\'" \' b=" rel=preconnect href=https://leak.example.com ">',
    '<svg><h:link xmlns:h="http://www.w3.org/1999/xhtml" rel="dns-prefetch"/></svg>',
  ]) assert.match(check("game/index.html", m), /<link> tag.*<style>/, m);
  assert.match(check("game/a.svg", "<x:link rel='a'/>"), /<link>/);
});

test("a game page has no frames", () => {
  for (const m of ["<iframe src=a.html></iframe>", "<IFRAME>", "<frameset><frame src=a.html>", "<template><iframe></iframe></template>", '<svg><h:iframe xmlns:h="http://www.w3.org/1999/xhtml"/></svg>',
    // An about:blank <object>/<embed> is a nested browsing context too (measured on WebView 159).
    "<object type=text/html data=about:blank></object>", "<EMBED src=about:blank>", "<embed/>", '<svg><h:object xmlns:h="http://www.w3.org/1999/xhtml"/></svg>']) {
    assert.match(check("game/index.html", m), /no frames, it is one document/, m);
  }
  assert.equal(check("game/index.html", "<p>A steady frame rate; no iframe here</p><framed-box></framed-box>"), null);
  assert.equal(check("game/index.html", "<p>An object lesson, embedded</p><objects-list></objects-list><embedder></embedder>"), null);
});

test("srcdoc, entities, ATTLIST, xml-stylesheet and the DNS-prefetch switch are refused", () => {
  for (const [m, word] of [
    ['<div srcdoc="&lt;p&gt;"></div>', "srcdoc"],
    ['<meta http-equiv="X-DNS-Prefetch-Control" content=on>', "x-dns-prefetch-control"],
    ['<!DOCTYPE svg [<!ENTITY p "x">]><svg/>', "<!entity"],
    ['<!DOCTYPE svg [<!ATTLIST a b CDATA "x">]><svg/>', "<!attlist"],
    ['<?xml-stylesheet href="s.xsl"?><svg/>', "<?xml-stylesheet"],
    ['<script type="speculationrules">{}</script>', "speculationrules"],
  ]) assert.match(check("game/p.svg", m), new RegExp(word.replace(/[?!]/g, "\\$&")), m);
});

test("bytes a text search can't see through are refused", () => {
  assert.match(markupProblem("game/a.svg", Buffer.from([0x3c, 0x1b, 0x28, 0x42])), /ESC/);
  assert.match(markupProblem("game/a.html", Buffer.from("<p>", "utf16le")), /NUL/);
  assert.match(markupProblem("game/a.html", Buffer.from([0xfe, 0xff, 0x3c])), /UTF-16/);
});

test("ordinary game markup passes, and only markup is checked", () => {
  for (const m of [
    '<style>@import "a.css"; a:link {color:red}</style><p>Tom &amp; Jerry, preload prefetch</p>',
    '<script>if (a && b) preload(); const linkCount = 1; blink()</script><a href="#x">link</a>',
    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>',
  ]) assert.equal(check("game/index.html", m), null, m);
  assert.equal(check("game/main.js", 'document.head.append("<link rel=preconnect>")'), null);
  assert.equal(check("game/a.png", "<link>"), null);
});

test("the starter template and the engine check page pass", () => {
  for (const p of ["game/template/index.html", "game/check/game/index.html"]) {
    assert.equal(markupProblem(p, readFileSync(join(SDK, p))), null, p);
  }
});

test("pageWarnings names what Kino blocks at run time, without refusing", () => {
  const w = (path, text) => pageWarnings(path, Buffer.from(text));
  assert.match(w("game/index.html", '<button onclick="go()">').join(), /inline on…= handler.*addEventListener/);
  assert.deepEqual(w("game/main.js", 'el.onclick = go; const onx = 1'), [], "an on* property in a script is fine");
  assert.match(w("game/index.html", '<a href="javascript:go()">').join(), /javascript: URL/);
  assert.match(w("game/main.js", "document.write('<p>')").join(), /document.write throws/);
  assert.match(w("game/main.js", "f.srcdoc = html").join(), /srcdoc/);
  assert.match(w("game/main.js", 'x.responseType = "document"').join(), /XMLHttpRequest documents/);
  assert.match(w("game/main.js", "const d = x.responseXML").join(), /XMLHttpRequest documents/);
  assert.deepEqual(w("game/a.png", "javascript:"), []);
  assert.deepEqual(w("game/main.js", 'addEventListener("click", go); fetch("data.json")'), []);
});

test("the starter template has no run-time warnings", () => {
  for (const p of ["game/template/index.html", "game/template/main.js"]) assert.deepEqual(pageWarnings(p, readFileSync(join(SDK, p))), [], p);
});
