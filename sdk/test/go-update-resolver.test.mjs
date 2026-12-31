// go.updateResolver (Kino 1.1.3, additive): Kino's verified install sheet for the app the plugin's manifest declares in
// externalResolver. Mirrors ScreenGoUpdateResolverParseTest and ScreenGoUpdateResolverTest in the app.
import assert from "node:assert/strict";
import test from "node:test";
import { contract } from "../contract.mjs";
import { checkScreenAnswer, checkScreenTree } from "../screen.mjs";
import { TABLES } from "../guide-tables.mjs";
import { updateResolverGoLine } from "../run.mjs";

const goOf = (go, apiVersion) => {
  const r = checkScreenAnswer({ go }, "es", apiVersion === undefined ? {} : { apiVersion });
  return { go: r.answer?.go, dropped: r.dropped };
};

test("contract: updateResolver closes the go shapes, ships in Kino 1.1.3 and carries no apiVersion of its own", () => {
  const shapes = contract.manifest.screen.goShapes;
  assert.equal(shapes[shapes.length - 1], "updateResolver");
  const G = contract.manifest.screen.goUpdateResolver;
  assert.equal(G.value, true);
  assert.deepEqual(G.fromTriggers, ["press", "submit"]);
  assert.equal("apiVersion" in G, false);
  assert.ok(contract.manifest.screen.context.capsValues.includes("updateResolver"));
  assert.equal(contract.additiveFromApp["screen.updateResolver"], "1.1.3");
  assert.equal(contract.additiveFromApp["go.updateResolver"], "1.1.3");
});

test("an answer's go.updateResolver is kept only as true, at any apiVersion (additive)", () => {
  for (const apiVersion of [undefined, 14, 35]) assert.deepEqual(goOf({ updateResolver: true }, apiVersion).go, { updateResolver: true });
  for (const bad of [false, "x", 1, {}, null, { url: "https://example.com/a.apk" }]) {
    const r = goOf({ updateResolver: bad });
    assert.equal(r.go ?? null, null, JSON.stringify(bad));
    assert.ok(r.dropped.some((d) => d.includes("go.updateResolver") && d.includes("must be true")), JSON.stringify(bad));
  }
});

test("go.updateResolver takes no other key beside it, so it can never name a url or a hash", () => {
  const r = goOf({ updateResolver: true, url: "https://example.com/a.apk" });
  assert.equal(r.go ?? null, null);
  assert.ok(r.dropped.some((d) => d.includes("exactly one of") && d.includes("updateResolver")));
});

test("a node's onPressed go.updateResolver is kept in the tree", () => {
  const tree = { type: "ElevatedButton", key: "u", labelText: "Actualizar", onPressed: { go: { updateResolver: true } } };
  const r = checkScreenTree(tree, "es", undefined, { apiVersion: 35 });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.tree.onTap.go, { updateResolver: true });
});

test("the guide's go table lists updateResolver as the person's own tap on your screen", () => {
  assert.match(TABLES.screenGo(), /\| `updateResolver` \|.*only the person's own press or submit on your screen/);
});

test("run.mjs drops go.updateResolver on open and on a change, keeps it for a tap, and says when the manifest declares no app", () => {
  const go = { updateResolver: true };
  const manifest = { externalResolver: { package: "com.example.resolver" } };
  assert.equal(updateResolverGoLine(go, null, manifest), false);
  assert.equal(updateResolverGoLine(go, { name: "open", trigger: "press" }, manifest), false);
  assert.equal(updateResolverGoLine(go, { name: "typed", trigger: "change" }, manifest), false);
  assert.equal(updateResolverGoLine(go, { name: "tapped", trigger: "press" }, manifest), true);
  assert.equal(updateResolverGoLine(go, { name: "tapped", trigger: "press" }, {}), true);
  assert.equal(updateResolverGoLine({}, { name: "tapped", trigger: "press" }, manifest), false);
});
