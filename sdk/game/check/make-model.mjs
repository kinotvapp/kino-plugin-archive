#!/usr/bin/env node
// Writes game/assets/model.glb for the engine check's 3D tile: a flat-shaded cube with a pyramid on top, vertex colors,
// made here so the check ships no third-party asset. glTF 2.0 binary: one mesh, two primitives, positions, normals,
// COLOR_0 and uint16 indices.   node make-model.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const sub = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };

/** Faces (counter-clockwise polygons with one color each) as flat-shaded arrays: every face has its own vertices. */
function primitive(faces) {
  const pos = [], nor = [], col = [], idx = [];
  for (const { pts, color } of faces) {
    const n = unit(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]))), base = pos.length / 3;
    for (const p of pts) { pos.push(...p); nor.push(...n); col.push(...color); }
    for (let i = 1; i + 1 < pts.length; i++) idx.push(base, base + i, base + i + 1);
  }
  return { pos, nor, col, idx };
}

const C = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map((p) => p.map((v) => v * 0.6));
const cube = primitive([
  { pts: [C[4], C[5], C[6], C[7]], color: [0.9, 0.3, 0.3] }, // +z
  { pts: [C[1], C[0], C[3], C[2]], color: [0.3, 0.8, 0.4] }, // -z
  { pts: [C[5], C[1], C[2], C[6]], color: [0.3, 0.5, 0.95] }, // +x
  { pts: [C[0], C[4], C[7], C[3]], color: [0.95, 0.8, 0.3] }, // -x
  { pts: [C[0], C[1], C[5], C[4]], color: [0.6, 0.6, 0.65] }, // -y
  { pts: [C[7], C[6], C[2], C[3]], color: [0.7, 0.4, 0.9] }, // +y
]);
const top = [0, 1.5, 0], B = [C[7], C[6], C[2], C[3]].map(([x, , z]) => [x * 1.1, 0.62, z * 1.1]);
const roof = primitive([
  { pts: [B[0], B[1], top], color: [1, 0.55, 0.2] },
  { pts: [B[1], B[2], top], color: [0.95, 0.35, 0.55] },
  { pts: [B[2], B[3], top], color: [0.25, 0.85, 0.85] },
  { pts: [B[3], B[0], top], color: [0.85, 0.9, 0.3] },
  { pts: [B[3], B[2], B[1], B[0]], color: [0.4, 0.4, 0.45] },
]);

/** The model as a .glb file. */
export function makeModel() {
  const chunks = [], views = [], accessors = [], prims = [];
  let offset = 0;
  const add = (typed, target) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    chunks.push(bytes);
    offset += bytes.length;
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    return views.length - 1;
  };
  const vec3 = (arr) => {
    const f = new Float32Array(arr), min = [0, 1, 2].map((k) => Math.min(...arr.filter((_, i) => i % 3 === k))), max = [0, 1, 2].map((k) => Math.max(...arr.filter((_, i) => i % 3 === k)));
    accessors.push({ bufferView: add(f, 34962), componentType: 5126, count: arr.length / 3, type: "VEC3", min, max });
    return accessors.length - 1;
  };
  for (const p of [cube, roof]) {
    const POSITION = vec3(p.pos), NORMAL = vec3(p.nor), COLOR_0 = vec3(p.col);
    accessors.push({ bufferView: add(new Uint16Array(p.idx), 34963), componentType: 5123, count: p.idx.length, type: "SCALAR" });
    prims.push({ attributes: { POSITION, NORMAL, COLOR_0 }, indices: accessors.length - 1, material: 0 });
  }
  const bin = Buffer.concat(chunks);
  const gltf = {
    asset: { version: "2.0", generator: "kino engine check make-model.mjs" },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "house" }],
    meshes: [{ name: "house", primitives: prims }],
    materials: [{ name: "vertex colors", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
    buffers: [{ byteLength: bin.length }], bufferViews: views, accessors,
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, json, bh, bin]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(fileURLToPath(new URL("./game/assets/model.glb", import.meta.url)), makeModel());
}
