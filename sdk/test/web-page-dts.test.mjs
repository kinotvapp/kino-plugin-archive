// Drift guard: the page's `kino` object that Kino injects (app/src/main/assets/web-screen/kino-bridge.js) and its typings
// (docs/plugins/kino.d.ts, namespace KinoWebPage) name the same members, one level deep.
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const ROOT = new URL("../../../", import.meta.url);
const NEEDS_KINO_REPO = "needs files of the Kino repo that this template does not have";
const BRIDGE = new URL("app/src/main/assets/web-screen/kino-bridge.js", ROOT);
const bridge = existsSync(BRIDGE) ? readFileSync(BRIDGE, "utf8") : "";
const dts = readFileSync(new URL("kino.d.ts", new URL("../../", import.meta.url)), "utf8");
const test = (name, fn) => nodeTest(name, { skip: bridge ? false : NEEDS_KINO_REPO }, fn);

/** The page's `window.kino`, built by running the bridge against a port that drops every message. */
function pageKino() {
  const window = { kinoBridge: { postMessage() {} } };
  runInNewContext(bridge, { window, JSON, Object, Promise, Error, String, isFinite, Array, Math });
  return window.kino;
}

/** `{ InterfaceName: [member, ...] }` of the KinoWebPage namespace. */
function pageInterfaces() {
  const ns = dts.slice(dts.indexOf("declare namespace KinoWebPage {"));
  const body = ns.slice(0, ns.indexOf("\n}\n"));
  const out = {};
  // A one-line interface (`interface PageError extends Error { code: ErrorCode }`) has no members listed here.
  for (const [, name, members = ""] of body.matchAll(/\n {2}interface (\w+)(?: extends [^{]+)? \{(?:[^\n]*\}|([\s\S]*?)\n {2}\})/g)) {
    out[name] = [...members.matchAll(/\n {4}(?:readonly )?(\w+)\??[(:]/g)].map((m) => m[1]);
  }
  return out;
}

const sorted = (a) => [...a].sort();

test("kino-bridge.js and kino.d.ts KinoWebPage declare the same page API", () => {
  const kino = pageKino(), types = pageInterfaces();
  assert.deepEqual(sorted(Object.keys(kino)), sorted(types.Kino), "window.kino members vs interface Kino");
  const memberType = {};
  for (const [, member, type] of dts.slice(dts.indexOf("  interface Kino {")).split("\n  }")[0].matchAll(/\n {4}(\w+): (\w+);/g)) memberType[member] = type;
  for (const [member, type] of Object.entries(memberType)) {
    assert.ok(types[type], `interface ${type} is declared`);
    if (member === "device") {
      // Kino fills the device fields at runtime; the bridge itself only defines onChange.
      assert.deepEqual(Object.getOwnPropertyNames(kino.device), ["onChange"]);
      assert.ok(types.Device.includes("onChange"));
      continue;
    }
    assert.deepEqual(sorted(Object.getOwnPropertyNames(kino[member])), sorted(types[type]), `kino.${member} vs interface ${type}`);
  }
});
