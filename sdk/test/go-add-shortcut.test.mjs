// go.addShortcut (apiVersion 35, additive): Android's launcher is asked to pin a shortcut to the calling plugin. Mirrors
// ScreenGoAddShortcutParseTest and ScreenGoAddShortcutTest in the app.
import assert from "node:assert/strict";
import test from "node:test";
import { contract } from "../contract.mjs";
import { checkScreenAnswer, checkScreenTree } from "../screen.mjs";
import { TABLES } from "../guide-tables.mjs";
import { addShortcutGoLine } from "../run.mjs";

const goOf = (go, apiVersion) => {
  const r = checkScreenAnswer({ go }, "es", apiVersion === undefined ? {} : { apiVersion });
  return { go: r.answer?.go, dropped: r.dropped };
};

test("contract: addShortcut closes the go shapes, ships in apiVersion 35 (0.9.94) and carries no apiVersion of its own", () => {
  const shapes = contract.manifest.screen.goShapes;
  assert.equal(shapes[shapes.length - 1], "addShortcut");
  const A = contract.manifest.screen.goAddShortcut;
  assert.equal(A.value, true);
  assert.deepEqual(A.fromTriggers, ["press", "submit"]);
  assert.equal("apiVersion" in A, false);
  assert.equal(contract.maxApiVersion, 35);
  assert.equal(contract.additiveFromApp["go.addShortcut"], "0.9.94");
});

test("an answer's go.addShortcut is kept only as true, at any apiVersion (additive)", () => {
  for (const apiVersion of [undefined, 14, 35]) assert.deepEqual(goOf({ addShortcut: true }, apiVersion).go, { addShortcut: true });
  for (const bad of [false, "yes", 1, {}, null, { id: "other" }]) {
    const r = goOf({ addShortcut: bad });
    assert.equal(r.go ?? null, null, JSON.stringify(bad));
    assert.ok(r.dropped.some((d) => d.includes("go.addShortcut") && d.includes("must be true")), JSON.stringify(bad));
  }
});

test("go.addShortcut takes no other key beside it, so it can never name another plugin", () => {
  const r = goOf({ addShortcut: true, pluginId: "other" });
  assert.equal(r.go ?? null, null);
  assert.ok(r.dropped.some((d) => d.includes("exactly one of") && d.includes("addShortcut")));
});

test("a node's onPressed go.addShortcut is kept in the tree", () => {
  const tree = { type: "ElevatedButton", key: "pin", labelText: "Agregar ícono al inicio", onPressed: { go: { addShortcut: true } } };
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.tree.onTap.go, { addShortcut: true });
});

test("the guide's go table lists addShortcut as the person's own tap on your screen", () => {
  assert.match(TABLES.screenGo(), /\| `addShortcut` \|.*only the person's own press or submit on your screen/);
});

test("run.mjs drops go.addShortcut on open and on a change, keeps it for a tap", () => {
  const go = { addShortcut: true };
  assert.equal(addShortcutGoLine(go, null), false);
  assert.equal(addShortcutGoLine(go, { name: "open", trigger: "press" }), false);
  assert.equal(addShortcutGoLine(go, { name: "typed", trigger: "change" }), false);
  assert.equal(addShortcutGoLine(go, { name: "tapped", trigger: "press" }), true);
  assert.equal(addShortcutGoLine({}, { name: "tapped", trigger: "press" }), false);
});
