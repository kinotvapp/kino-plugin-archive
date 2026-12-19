import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeModel } from "../game/check/make-model.mjs";

const NEEDS_KINO_REPO = "needs files of the Kino repo that this template does not have";
const CHECK = fileURLToPath(new URL("../game/check/", import.meta.url));

test("the engine check's model is a valid glTF 2.0 binary, and the committed file is the generator's", () => {
  const b = makeModel();
  assert.equal(b.readUInt32LE(0), 0x46546c67, "magic glTF");
  assert.equal(b.readUInt32LE(4), 2);
  assert.equal(b.readUInt32LE(8), b.length);
  const jl = b.readUInt32LE(12);
  assert.equal(b.readUInt32LE(16), 0x4e4f534a, "JSON chunk");
  assert.equal(jl % 4, 0);
  const g = JSON.parse(b.subarray(20, 20 + jl).toString("utf8"));
  const bl = b.readUInt32LE(20 + jl);
  assert.equal(b.readUInt32LE(24 + jl), 0x004e4942, "BIN chunk");
  assert.equal(28 + jl + bl, b.length);
  assert.equal(g.asset.version, "2.0");
  assert.equal(g.buffers[0].byteLength, bl);
  const size = { VEC3: 12, SCALAR: 2 };
  for (const a of g.accessors) {
    const v = g.bufferViews[a.bufferView];
    assert.ok(v.byteOffset + v.byteLength <= bl);
    assert.equal(a.count * size[a.type], v.byteLength);
  }
  for (const p of g.meshes[0].primitives) {
    const ix = g.accessors[p.indices], view = g.bufferViews[ix.bufferView];
    const idx = new Uint16Array(b.buffer.slice(b.byteOffset + 28 + jl + view.byteOffset, b.byteOffset + 28 + jl + view.byteOffset + view.byteLength));
    assert.ok(Math.max(...idx) < g.accessors[p.attributes.POSITION].count);
    assert.equal(ix.count % 3, 0);
  }
  assert.deepEqual(readFileSync(join(CHECK, "game/assets/model.glb")), b, "run: node sdk/game/check/make-model.mjs");
});

test("the 3D tile's three.js files are the pinned upstream r185 build (THIRD_PARTY_NOTICES.md)", { skip: NEEDS_KINO_REPO }, () => {
  const sha = (p) => createHash("sha256").update(readFileSync(join(CHECK, "game/lib", p))).digest("hex");
  const notices = readFileSync(fileURLToPath(new URL("../../../THIRD_PARTY_NOTICES.md", import.meta.url)), "utf8");
  for (const p of ["three.module.min.js", "three.core.min.js", "addons/loaders/GLTFLoader.js", "addons/utils/BufferGeometryUtils.js", "addons/utils/SkeletonUtils.js"]) {
    assert.ok(notices.includes(sha(p)), `${p} sha256 ${sha(p)} is in THIRD_PARTY_NOTICES.md`);
  }
});
