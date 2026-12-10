// go.applyImageTheme (apiVersion 33, the twenty-first go shape): a plugin's own screen answers a person's press with an image
// Kino offers as their theme, behind its own confirmation sheet. Mirrors ScreenGoApplyImageThemeParseTest in the app.
import assert from "node:assert/strict";
import test from "node:test";
import { contract } from "../contract.mjs";
import { checkPanelScreenAnswer, checkScreenAnswer, checkScreenTree } from "../screen.mjs";
import { TABLES } from "../guide-tables.mjs";

const A = contract.manifest.screen.goApplyImageTheme;
const API = A.apiVersion;
const answerGo = (go, apiVersion = API) => {
  const r = checkScreenAnswer({ go }, "es", { apiVersion });
  return { go: r.answer?.go, dropped: r.dropped };
};
const url = "https://img.example.org/a.jpg";
const data = Buffer.from("not really a jpeg").toString("base64");

test("contract: applyImageTheme is the twenty-first shape, apiVersion 33, with the app's numbers", () => {
  const shapes = contract.manifest.screen.goShapes;
  assert.equal(shapes.length, 23);
  assert.equal(shapes[20], "applyImageTheme");
  assert.deepEqual(A.fields, ["name", "image", "colors", "fit", "dim"]);
  assert.equal(API, 33);
  assert.equal(A.maxNameChars, 40);
  assert.equal(A.maxUrlChars, 2048);
  assert.equal(A.maxDataBytes, 1400000);
  assert.deepEqual(A.mimes, ["image/jpeg", "image/png", "image/webp"]);
  assert.deepEqual(A.fits, ["cover", "contain"]);
  assert.equal(A.maxDim, 0.9);
  assert.deepEqual(A.fromTriggers, ["press", "submit"]);
  assert.equal(contract.maxApiVersion, 37);
  assert.equal(contract.apiVersion, 37);
  assert.equal(contract.apiVersionFromApp["33"], "0.9.93");
});

test("the name is cleaned like a go.url title (control and direction characters out)", () => {
  const r = answerGo({ applyImageTheme: { name: "  Ma\nr\u202Ee ", image: { url } } });
  assert.deepEqual(r.dropped, []);
  assert.equal(r.go.applyImageTheme.name, "Mare");
});

test("an answer's go.applyImageTheme keeps an https url, with the defaults filled", () => {
  const r = answerGo({ applyImageTheme: { name: " Atardecer ", image: { url } } });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.go, { applyImageTheme: { name: "Atardecer", image: { url }, fit: "cover" } });
});

test("an answer's go.applyImageTheme keeps inline data with a mime, colours, fit and dim", () => {
  const g = { name: "Mar", image: { data, mime: "image/png" }, colors: { accent: "#112233", background: "#000000" }, fit: "contain", dim: 0.5 };
  const r = answerGo({ applyImageTheme: g });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.go, { applyImageTheme: g });
});

test("a node's own action may carry a url but never inline data", () => {
  const ok = checkScreenTree({ type: "ElevatedButton", key: "b", labelText: "Usar", onPressed: { go: { applyImageTheme: { name: "Mar", image: { url } } } } }, "es", undefined, { apiVersion: API });
  assert.deepEqual(ok.dropped, []);
  assert.deepEqual(ok.tree.onTap.go.applyImageTheme.image, { url });
  const bad = checkScreenTree({ type: "ElevatedButton", key: "b", labelText: "Usar", onPressed: { go: { applyImageTheme: { name: "Mar", image: { data, mime: "image/png" } } } } }, "es", undefined, { apiVersion: API });
  assert.ok(bad.dropped.some((d) => d.includes("go.applyImageTheme image.data is accepted only in the answer to a press, not in a node's own action")), bad.dropped.join("\n"));
  assert.equal(bad.tree.onTap?.go ?? null, null);
});

test("each bad value drops the whole go, with the app's reason", () => {
  const cases = [
    [{ name: "", image: { url } }, "name must be 1 to 40 characters"],
    [{ name: "x".repeat(41), image: { url } }, "name must be 1 to 40 characters"],
    [{ name: "a", image: { url }, other: 1 }, "takes only name, image, colors, fit, dim"],
    [{ name: "a" }, "image must be an object"],
    [{ name: "a", image: {} }, "image needs exactly one of url or data"],
    [{ name: "a", image: { url, data, mime: "image/png" } }, "image needs exactly one of url or data"],
    [{ name: "a", image: { url, mime: "image/png" } }, "image.mime goes only with data"],
    [{ name: "a", image: { url: "http://x.example/a.jpg" } }, "image.url must be an https address of at most 2048 characters"],
    [{ name: "a", image: { url: "https://x.example/" + "a".repeat(2048) } }, "image.url must be an https address of at most 2048 characters"],
    [{ name: "a", image: { data, mime: "image/gif" } }, "image.mime must be image/jpeg, image/png, image/webp"],
    [{ name: "a", image: { data: "***", mime: "image/png" } }, "image.data is not base64"],
    [{ name: "a", image: { data: Buffer.alloc(1400001).toString("base64"), mime: "image/png" } }, "image.data is over 1400000 bytes"],
    [{ name: "a", image: { url }, fit: "width" }, "fit \"width\" is not cover or contain"],
    [{ name: "a", image: { url }, dim: 0.95 }, "dim must be a number from 0 to 0.9"],
    [{ name: "a", image: { url }, dim: "0.5" }, "dim must be a number from 0 to 0.9"],
    [{ name: "a", image: { url }, colors: { nope: "#112233" } }, "colors.nope is not a colour role"],
    [{ name: "a", image: { url }, colors: { accent: "red" } }, "colors.accent must look like #RRGGBB"],
    [{ name: "a", image: { url }, colors: [] }, "colors must be an object"],
  ];
  for (const [g, why] of cases) {
    const r = answerGo({ applyImageTheme: g });
    assert.equal(r.go ?? null, null, why);
    assert.ok(r.dropped.some((d) => d.includes(`go.applyImageTheme ${why}`)), `${why}\n${r.dropped.join("\n")}`);
  }
  const notObj = answerGo({ applyImageTheme: "x" });
  assert.ok(notObj.dropped.some((d) => d.includes("go.applyImageTheme is not an object")));
});

test("colors.primary is read as accent; with accent too it is refused", () => {
  const r = answerGo({ applyImageTheme: { name: "A", image: { url }, colors: { primary: "#FB7299" } } });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.go.applyImageTheme.colors, { accent: "#FB7299" });
  const both = answerGo({ applyImageTheme: { name: "A", image: { url }, colors: { primary: "#FB7299", accent: "#FF0000" } } });
  assert.equal(both.go ?? null, null);
  assert.ok(both.dropped.some((d) => d.includes("primary is accent: give one")), both.dropped.join("\n"));
});

test("a data: url prefix sets the mime; a different mime or an unsupported type is refused", () => {
  const ok = answerGo({ applyImageTheme: { name: "A", image: { data: `data:image/png;base64,${data}` } } });
  assert.deepEqual(ok.dropped, []);
  assert.deepEqual(ok.go.applyImageTheme.image, { data, mime: "image/png" });
  const cases = [
    [{ data: `data:image/png;base64,${data}`, mime: "image/jpeg" }, "image.mime does not match the data: prefix"],
    [{ data: `data:image/gif;base64,${data}` }, "image.mime must be"],
    [{ data }, "image.mime must be"],
  ];
  for (const [image, why] of cases) {
    const r = answerGo({ applyImageTheme: { name: "A", image } });
    assert.equal(r.go ?? null, null, why);
    assert.ok(r.dropped.some((d) => d.includes(`go.applyImageTheme ${why}`)), `${why}\n${r.dropped.join("\n")}`);
  }
});

test("inline data of exactly the cap is kept", () => {
  const r = answerGo({ applyImageTheme: { name: "a", image: { data: Buffer.alloc(1400000, 1).toString("base64"), mime: "image/webp" } } });
  assert.deepEqual(r.dropped, []);
  assert.ok(r.go?.applyImageTheme);
});

test("below apiVersion 33 the go is dropped", () => {
  const r = answerGo({ applyImageTheme: { name: "a", image: { url } } }, API - 1);
  assert.equal(r.go ?? null, null);
  assert.ok(r.dropped.some((d) => d.includes("go.applyImageTheme needs apiVersion 33")), r.dropped.join("\n"));
});

test("a panel drops it: only the plugin's own screen offers an image theme", () => {
  const r = checkPanelScreenAnswer({ go: { applyImageTheme: { name: "a", image: { url } } } }, "es", { apiVersion: API });
  assert.equal(r.answer?.go ?? null, null);
  assert.ok(r.dropped.some((d) => d.includes("panel: go.applyImageTheme is honoured only on the plugin's own screen, dropped")), r.dropped.join("\n"));
});

test("the guide's and ui.md's go tables list applyImageTheme, from apiVersion 33", () => {
  assert.match(TABLES.screenGo(), /\| `applyImageTheme` \|.*apiVersion 33/);
});
