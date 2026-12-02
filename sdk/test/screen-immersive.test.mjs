// apiVersion 35 (Kino 0.9.94, additive): the root Scaffold's `immersive` as the kit reads it (PluginScreenOutput.scaffoldImmersive).
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract } from "../contract.mjs";
import { checkPanelScreen, checkScreenTree } from "../screen.mjs";

const BODY = { type: "Text", text: "cuerpo" };
const LEADING = { type: "IconButton", icon: "arrow_back", labelText: "Atras", onPressed: "up" };
const read = (root, opts = { apiVersion: 35 }) => checkScreenTree(root, "es", undefined, opts);

test("the contract pins immersive: its field, Kino's Close size and the additive version", () => {
  assert.equal(contract.manifest.screen.scaffoldImmersive.field, "immersive");
  assert.equal(contract.manifest.screen.scaffoldImmersive.floatingCloseDp, 40);
  assert.equal(contract.additiveFromApp["scaffold.immersive"], "0.9.94");
});

test("a root Scaffold reads immersive: true, kept on the node only when true", () => {
  const r = read({ type: "Scaffold", immersive: true, body: BODY });
  assert.equal(r.tree.immersive, true);
  assert.deepEqual(r.dropped, []);
  for (const v of [false, null, undefined]) {
    const p = read({ type: "Scaffold", immersive: v, body: BODY });
    assert.equal(p.tree.immersive, undefined, String(v));
    assert.deepEqual(p.dropped, [], String(v));
  }
});

test("only the boolean true turns it on; anything else is ignored, logged", () => {
  for (const bad of ["true", 1, {}, []]) {
    const r = read({ type: "Scaffold", immersive: bad, body: BODY });
    assert.equal(r.tree.immersive, undefined);
    assert.ok(r.dropped.some((d) => d.includes("scaffold immersive") && d.includes("is not true or false, ignored")), r.dropped.join("\n"));
  }
});

test("a nested Scaffold is dropped with its immersive, an immersive anywhere else is ignored", () => {
  const nested = read({ type: "Column", children: [{ type: "Scaffold", immersive: true, body: BODY }, { type: "Text", text: "ok" }] });
  assert.equal(JSON.stringify(nested.tree).includes("scaffold"), false);
  assert.ok(nested.dropped.some((d) => d.includes("only as the root")), nested.dropped.join("\n"));
  const other = read({ type: "Column", immersive: true, children: [BODY] });
  assert.equal(other.tree.immersive, undefined);
});

test("immersive with a merging AppBar still reads both (Kino ignores the merge)", () => {
  const r = read({ type: "Scaffold", immersive: true, appBar: { type: "AppBar", title: "x", leading: LEADING, mergeWithKinoBar: true }, body: BODY });
  assert.equal(r.tree.immersive, true);
  assert.equal(r.tree.appBar.mergeWithKinoBar, true);
});

test("a player panel ignores immersive, logged", () => {
  const r = checkPanelScreen({ format: "screen", root: { type: "Scaffold", immersive: true, body: BODY } }, "es", {});
  assert.ok(r.dropped.includes("screen: scaffold immersive works only on a screen, ignored in a player panel"), r.dropped.join("\n"));
});
