// game/postfx.mjs: optional WebGL post-processing and 2D lights, against a fake WebGL context that records calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { postfx, MAX_LIGHTS } from "../game/postfx.mjs";

function fakeGL({ failCompile = false } = {}) {
  const calls = [], gl = { calls };
  let id = 0;
  const consts = ["VERTEX_SHADER", "FRAGMENT_SHADER", "COMPILE_STATUS", "LINK_STATUS", "TEXTURE_2D", "RGBA", "UNSIGNED_BYTE", "LINEAR", "CLAMP_TO_EDGE", "TEXTURE_MIN_FILTER", "TEXTURE_MAG_FILTER", "TEXTURE_WRAP_S", "TEXTURE_WRAP_T", "FRAMEBUFFER", "COLOR_ATTACHMENT0", "ARRAY_BUFFER", "STATIC_DRAW", "FLOAT", "TRIANGLE_STRIP", "TEXTURE0", "UNPACK_FLIP_Y_WEBGL"];
  consts.forEach((c, i) => { gl[c] = i + 1; });
  for (const n of ["shaderSource", "compileShader", "attachShader", "bindAttribLocation", "linkProgram", "useProgram", "bindTexture", "texImage2D", "texParameteri", "bindFramebuffer", "framebufferTexture2D", "bindBuffer", "bufferData", "enableVertexAttribArray", "vertexAttribPointer", "pixelStorei", "viewport", "activeTexture", "drawArrays", "deleteShader", "deleteProgram", "deleteTexture", "deleteFramebuffer", "deleteBuffer", "uniform1i", "uniform1f", "uniform2f", "uniform4fv", "uniform3fv"]) gl[n] = (...a) => { calls.push([n, ...a]); };
  for (const n of ["createShader", "createProgram", "createTexture", "createFramebuffer", "createBuffer"]) gl[n] = (...a) => { const o = { kind: n, id: ++id, arg: a[0] }; calls.push([n, ...a]); return o; };
  gl.failCompile = failCompile;
  gl.getShaderParameter = () => !gl.failCompile;
  gl.getExtension = (n) => (n === "WEBGL_lose_context" ? { loseContext: () => calls.push(["loseContext"]) } : null);
  gl.getProgramParameter = () => true;
  gl.getShaderInfoLog = () => "boom";
  gl.getProgramInfoLog = () => "";
  gl.getUniformLocation = (p, name) => ({ name });
  return gl;
}
function fakeCanvas(gl, w = 320, h = 180) {
  const l = {};
  return { width: w, height: h, style: {}, listeners: l, getContext: (t) => (gl && t === "webgl" ? gl : null),
    addEventListener: (e, f) => { l[e] = f; }, removeEventListener: (e) => { delete l[e]; }, remove() { this.removed = true; } };
}
const make = (effects, extra = {}, glOpts) => {
  const gl = fakeGL(glOpts), source = fakeCanvas(null, 320, 180), canvas = fakeCanvas(gl, 1, 1);
  return { gl, source, canvas, fx: postfx(source, { effects, canvas, ...extra }) };
};
const names = (gl, n) => gl.calls.filter((c) => c[0] === n);
const sources = (gl) => names(gl, "shaderSource").map((c) => c[2]).filter((s) => !s.startsWith("attribute"));

test("each effect compiles and links one program; blur runs two passes with one program", () => {
  const { gl, fx } = make(["crt", "blur", "vignette"]);
  assert.equal(fx.available, true);
  assert.equal(names(gl, "linkProgram").length, 3);
  assert.equal(sources(gl).length, 3);
  fx.render();
  assert.equal(names(gl, "drawArrays").length, 4);
});

test("passes run in the listed order, ping-pong, the last to the screen; texture reused", () => {
  const { gl, fx } = make(["scanlines", "bloom", "grade"]);
  const created = names(gl, "createTexture").length;
  fx.render();
  const binds = names(gl, "bindFramebuffer").map((c) => c[2]);
  assert.equal(binds[binds.length - 1], null);
  const uniformOrder = names(gl, "uniform1f").map((c) => c[1].name);
  assert.ok(uniformOrder.indexOf("uSpace") < uniformOrder.indexOf("uThr"));
  assert.ok(uniformOrder.indexOf("uThr") < uniformOrder.indexOf("uBri"));
  const fbs = names(gl, "bindFramebuffer").filter((c) => c[2]).map((c) => c[2].id);
  fx.render(); fx.render();
  assert.equal(names(gl, "createTexture").length, created + 2, "only the two ping-pong targets were added, nothing per frame");
  assert.equal(names(gl, "texImage2D").filter((c) => c.length === 7).length, 3, "the canvas is uploaded once per render");
  assert.ok(fbs.length >= 1);
});

test("uniforms follow set() and are clamped", () => {
  const { gl, fx } = make(["vignette", "grade"]);
  fx.set("vignette", { strength: 5, radius: -3 });
  fx.set("grade", { contrast: NaN, saturation: 99 });
  fx.set("nope", { x: 1 });
  fx.render();
  const u = (n) => names(gl, "uniform1f").filter((c) => c[1].name === n).at(-1)[2];
  assert.equal(u("uStr"), 1);
  assert.equal(u("uRad"), 0);
  assert.equal(u("uCon"), 1, "NaN falls back to the default");
  assert.equal(u("uSat"), 3);
});

test("constructor params are clamped too", () => {
  const { fx } = make(["blur"], { blur: { radius: 100 } });
  assert.equal(fx.params.blur.radius, 16);
});

test("lights: add/remove, colour parsing, cap, uniforms in device px", () => {
  const { gl, fx } = make(["lights"], { layout: { scale: 2 }, lights: { ambient: 0.5 } });
  const a = fx.lights.add({ x: 10, y: 20, radius: 30, color: "#ff0000", intensity: 2 });
  assert.deepEqual(a.rgb, [1, 0, 0]);
  const b = fx.lights.add({ x: 1, y: 1, color: [2, -1, 0.5] });
  assert.deepEqual(b.rgb, [1, 0, 0.5]);
  fx.render();
  const pos = names(gl, "uniform4fv").at(-1)[2];
  assert.deepEqual([...pos.slice(0, 4)], [20, 180 - 40, 60, 2]);
  assert.equal(names(gl, "uniform1f").filter((c) => c[1].name === "uCount").at(-1)[2], 2);
  fx.lights.remove(a);
  fx.render();
  assert.equal(names(gl, "uniform1f").filter((c) => c[1].name === "uCount").at(-1)[2], 1);
  fx.lights.clear();
  for (let i = 0; i < MAX_LIGHTS; i++) assert.ok(fx.lights.add({}));
  assert.equal(fx.lights.add({}), null);
});

test("no effects still draws one copy pass; unknown effects are ignored", () => {
  const { gl, fx } = make(["wobble"]);
  fx.render();
  assert.equal(names(gl, "drawArrays").length, 1);
});

test("fallback: no WebGL, or a shader that fails, is a no-op and available is false", () => {
  const source = fakeCanvas(null);
  const none = postfx(source, { effects: ["crt"], canvas: fakeCanvas(null) });
  assert.equal(none.available, false);
  none.render(); none.destroy(); none.lights.add({});
  const bad = make(["crt"], {}, { failCompile: true });
  assert.equal(bad.fx.available, false);
  assert.match(bad.fx.error, /boom/);
  assert.equal(postfx(source, { effects: ["crt"], document: {} }).available, false);
});

test("canvas follows the source backing store and the overlay ignores pointer events", () => {
  const { source, canvas, fx } = make(["crt"]);
  Object.assign(source.style, { position: "absolute", width: "100px" });
  source.width = 640; source.height = 360;
  fx.render();
  assert.equal(canvas.width, 640);
  assert.equal(canvas.height, 360);
  assert.equal(canvas.style.width, "100px");
  assert.equal(canvas.style.pointerEvents, "none");
});

test("context loss hides the overlay and skips drawing; restore rebuilds", () => {
  const { gl, canvas, fx } = make(["crt", "vignette"]);
  fx.render();
  let prevented = false;
  canvas.listeners.webglcontextlost({ preventDefault() { prevented = true; } });
  assert.ok(prevented);
  assert.equal(canvas.style.display, "none");
  const draws = names(gl, "drawArrays").length;
  fx.render();
  assert.equal(names(gl, "drawArrays").length, draws, "nothing drawn while lost");
  const links = names(gl, "linkProgram").length;
  canvas.listeners.webglcontextrestored();
  assert.equal(names(gl, "linkProgram").length, links + 2, "programs rebuilt");
  assert.equal(canvas.style.display, "");
  fx.render();
  assert.ok(names(gl, "drawArrays").length > draws);
});

test("destroy frees the GL objects and removes listeners", () => {
  const { gl, canvas, fx } = make(["crt", "blur"]);
  fx.render();
  fx.destroy();
  assert.equal(fx.available, false);
  assert.equal(names(gl, "deleteProgram").length, 2);
  assert.deepEqual(Object.keys(canvas.listeners), []);
  fx.render();
});

test("every fragment shader asks for highp when available; scanline phase is not raw fragcoord * 2pi", () => {
  const { gl } = make(["crt", "scanlines", "vignette", "blur", "bloom", "grade", "lights"]);
  const srcs = sources(gl);
  assert.equal(srcs.length, 7);
  for (const s of srcs) assert.match(s, /#ifdef GL_FRAGMENT_PRECISION_HIGH\s*precision highp float;\s*#else\s*precision mediump float;\s*#endif/);
  const scan = srcs.find((s) => s.includes("uSpace"));
  assert.doesNotMatch(scan, /gl_FragCoord\.y\s*\*\s*6\.28/);
  assert.match(scan, /mod\(gl_FragCoord\.y,\s*uSpace\)/);
});

test("textures: LINEAR, CLAMP_TO_EDGE, no mipmaps; flip-Y on", () => {
  const { gl, fx } = make(["crt", "blur"]);
  fx.render();
  const t = names(gl, "texParameteri");
  assert.ok(t.length >= 12);
  const ok = new Set([gl.LINEAR, gl.CLAMP_TO_EDGE]);
  for (const c of t) assert.ok(ok.has(c[3]), "only LINEAR / CLAMP_TO_EDGE values");
  assert.equal(names(gl, "generateMipmap").length, 0);
  assert.deepEqual(names(gl, "pixelStorei")[0].slice(1), [gl.UNPACK_FLIP_Y_WEBGL, true]);
});

test("overlay style re-syncs when only the source CSS box changes", () => {
  const { source, canvas, fx } = make(["crt"]);
  Object.assign(source.style, { left: "0px", top: "0px", width: "100px", height: "50px" });
  fx.render();
  Object.assign(source.style, { left: "10px", width: "120px" });
  fx.render();
  assert.equal(canvas.style.left, "10px");
  assert.equal(canvas.style.width, "120px");
});

test("resize() syncs backing size and style on demand", () => {
  const { source, canvas, fx } = make(["crt"]);
  source.width = 100; source.height = 50; source.style.width = "7px";
  fx.resize();
  assert.equal(canvas.width, 100);
  assert.equal(canvas.style.width, "7px");
});

test("restore failure: available false, partial objects deleted, context released", () => {
  const { gl, canvas, fx } = make(["crt"]);
  canvas.listeners.webglcontextlost({});
  gl.failCompile = true;
  const del = names(gl, "deleteShader").length;
  canvas.listeners.webglcontextrestored();
  assert.equal(fx.available, false);
  assert.ok(names(gl, "deleteShader").length > del);
  assert.equal(names(gl, "loseContext").length, 1);
  fx.render();
});

test("build failure and destroy release the context", () => {
  const bad = make(["crt"], {}, { failCompile: true });
  assert.ok(names(bad.gl, "deleteShader").length >= 1, "the failed shader is deleted");
  assert.equal(names(bad.gl, "loseContext").length, 1);
  const { gl, fx } = make(["crt"]);
  fx.destroy();
  assert.equal(names(gl, "loseContext").length, 1);
});
