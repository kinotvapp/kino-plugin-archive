// kino.theme.applyFromUrl / applyFromImage (apiVersion 37): the kit's simulation. It may start only from the person's own
// press (a screenEvent after a tap or submit) or a settings action, never a panelAction, an open or a tick.
import assert from "node:assert/strict";
import test from "node:test";
import { contract } from "../contract.mjs";
import { createKino } from "../kino-shim.mjs";
import { kitCall, kitScreenCall } from "../kit-call.mjs";

const manifest = (apiVersion = 37) => ({ id: "walls", name: "Walls", version: "1.0.0", apiVersion, entry: "plugin.js", hosts: ["konachan.com"], capabilities: ["search", "resolve"] });
const { kino } = createKino(manifest());
const url = "https://konachan.com/image/a.jpg";
const png = "data:image/png;base64," + Buffer.from("not really a png").toString("base64");
const press = (fn, f) => kitCall.run(fn, () => kitScreenCall.run({ press: true, tick: false }, f));

test("contract: the theme block", () => {
  const T = contract.theme;
  assert.equal(contract.maxApiVersion, 37);
  assert.equal(contract.apiVersionFromApp["37"], "0.9.96");
  assert.deepEqual(T.functions, ["applyFromUrl", "applyFromImage"]);
  assert.deepEqual(T.errorCodes, ["cancelled", "busy", "timeout", "not_allowed", "refused", "failed"]);
  assert.deepEqual([T.apiVersion, T.timeoutMs, T.maxDataBytes], [37, 120000, 1400000]);
  assert.deepEqual(T.fromExports, ["action", "screenEvent"]);
  assert.ok(contract.kinoJobs.forbiddenApis.includes("kino.theme"));
});

test("applyFromUrl resolves applied from a screen press and from a settings action", async () => {
  const req = { url, name: "Wallpaper de Anime", colors: { primary: "#FB7299", background: "#0E0E0E" }, fit: "cover", dim: 0.4 };
  assert.deepEqual(await press("screenEvent", () => kino.theme.applyFromUrl(req)), { applied: true });
  assert.deepEqual(await kitCall.run("action", () => kino.theme.applyFromUrl(req)), { applied: true });
});

test("applyFromImage takes a data: prefix", async () => {
  assert.deepEqual(await press("screenEvent", () => kino.theme.applyFromImage({ base64: png, name: "Mi Wallpaper" })), { applied: true });
});

test("outside the person's own press the answer is not_allowed", async () => {
  const no = { applied: false, error: "not_allowed" };
  assert.deepEqual(await kitCall.run("screenEvent", () => kitScreenCall.run({ press: false, tick: false }, () => kino.theme.applyFromUrl({ url, name: "x" }))), no);
  assert.deepEqual(await kitCall.run("screenEvent", () => kitScreenCall.run({ press: true, tick: true }, () => kino.theme.applyFromUrl({ url, name: "x" }))), no);
  assert.deepEqual(await press("panelAction", () => kino.theme.applyFromUrl({ url, name: "x" })), no);
  assert.deepEqual(await kitCall.run("job", () => kino.theme.applyFromUrl({ url, name: "x" })), no);
  assert.deepEqual(await kino.theme.applyFromUrl({ url, name: "x" }), no);
});

test("a bad shape rejects with a TypeError", async () => {
  const bad = (p) => assert.rejects(p, TypeError);
  await bad(press("screenEvent", () => kino.theme.applyFromUrl({ url: "http://konachan.com/a.jpg", name: "x" })));
  await bad(press("screenEvent", () => kino.theme.applyFromUrl({ url })));
  await bad(press("screenEvent", () => kino.theme.applyFromUrl(null)));
  await bad(press("screenEvent", () => kino.theme.applyFromImage({ base64: "AAAA", name: "x" }))); // no mime, no prefix
  await bad(press("screenEvent", () => kino.theme.applyFromImage({ base64: "A".repeat(Math.ceil(1400000 / 3) * 4 + 1), mime: "image/png", name: "x" })));
});

test("below apiVersion 37 there is no kino.theme", () => {
  assert.equal(createKino(manifest(36)).kino.theme, undefined);
});
