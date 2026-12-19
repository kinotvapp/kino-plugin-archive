// go.adultUnlock (Kino 1.0.0, additive) and the ctx field adultsUnlocked: Kino's own 18+ code prompt. Mirrors
// ScreenGoAdultUnlockParseTest and ScreenGoAdultUnlockTest in the app.
import assert from "node:assert/strict";
import test from "node:test";
import { contract } from "../contract.mjs";
import { checkScreenAnswer, checkScreenTree, fakeScreenContext, fakeScreenEvent } from "../screen.mjs";
import { TABLES } from "../guide-tables.mjs";
import { adultUnlockGoLine } from "../run.mjs";

const goOf = (go, apiVersion) => {
  const r = checkScreenAnswer({ go }, "es", apiVersion === undefined ? {} : { apiVersion });
  return { go: r.answer?.go, dropped: r.dropped };
};

test("contract: adultUnlock closes the go shapes, ships in Kino 1.0.0 and carries no apiVersion of its own", () => {
  const shapes = contract.manifest.screen.goShapes;
  assert.equal(shapes[shapes.length - 1], "adultUnlock");
  const A = contract.manifest.screen.goAdultUnlock;
  assert.equal(A.value, true);
  assert.deepEqual(A.fromTriggers, ["press", "submit"]);
  assert.equal("apiVersion" in A, false);
  assert.ok(contract.manifest.screen.context.capsValues.includes("adultUnlock"));
  assert.equal(contract.additiveFromApp["screen.adultUnlock"], "1.0.0");
});

test("an answer's go.adultUnlock is kept only as true, at any apiVersion (additive)", () => {
  for (const apiVersion of [undefined, 14, 35]) assert.deepEqual(goOf({ adultUnlock: true }, apiVersion).go, { adultUnlock: true });
  for (const bad of [false, "yes", 1, {}, null, { id: "other" }]) {
    const r = goOf({ adultUnlock: bad });
    assert.equal(r.go ?? null, null, JSON.stringify(bad));
    assert.ok(r.dropped.some((d) => d.includes("go.adultUnlock") && d.includes("must be true")), JSON.stringify(bad));
  }
});

test("go.adultUnlock takes no other key beside it, so it can never name another plugin", () => {
  const r = goOf({ adultUnlock: true, pluginId: "other" });
  assert.equal(r.go ?? null, null);
  assert.ok(r.dropped.some((d) => d.includes("exactly one of") && d.includes("adultUnlock")));
});

test("a node's onPressed go.adultUnlock is kept in the tree", () => {
  const tree = { type: "ElevatedButton", key: "unlock", labelText: "Desbloquear +18", onPressed: { go: { adultUnlock: true } } };
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.tree.onTap.go, { adultUnlock: true });
});

test("the guide's go table lists adultUnlock as the person's own tap on your screen", () => {
  assert.match(TABLES.screenGo(), /\| `adultUnlock` \|.*only the person's own press or submit on your screen/);
});

test("run.mjs drops go.adultUnlock on open and on a change, keeps it for a tap", () => {
  const go = { adultUnlock: true };
  assert.equal(adultUnlockGoLine(go, null), false);
  assert.equal(adultUnlockGoLine(go, { name: "open", trigger: "press" }), false);
  assert.equal(adultUnlockGoLine(go, { name: "typed", trigger: "change" }), false);
  assert.equal(adultUnlockGoLine(go, { name: "tapped", trigger: "press" }), true);
  assert.equal(adultUnlockGoLine({}, { name: "tapped", trigger: "press" }), false);
});

test("the fake ctx and event carry adultsUnlocked, false by default, overridable", () => {
  assert.equal(fakeScreenContext().adultsUnlocked, false);
  assert.equal(fakeScreenContext({ adultsUnlocked: true }).adultsUnlocked, true);
  assert.equal(fakeScreenEvent("tapped").adultsUnlocked, false);
  assert.equal(fakeScreenEvent("tapped", { adultsUnlocked: true }).adultsUnlocked, true);
});
