import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SERVER_SDK, findKit, kitBanner, childEnv, runKit, cut, kitResult } from "../mcp/kit.mjs";

function tmp(fn) {
  return async () => {
    const d = mkdtempSync(join(tmpdir(), "mcp-kit-"));
    try { await fn(d); } finally { rmSync(d, { recursive: true, force: true }); }
  };
}
function fakeSdk(d, files) {
  mkdirSync(join(d, "sdk"), { recursive: true });
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, "sdk", n), c);
  return { sdkDir: join(d, "sdk") };
}

test("findKit prefers the plugin's own sdk/", tmp((d) => {
  fakeSdk(d, { "validate.mjs": "" });
  writeFileSync(join(d, "contract.json"), JSON.stringify({ maxApiVersion: 7 }));
  const k = findKit(d);
  assert.equal(k.source, "plugin");
  assert.equal(k.maxApiVersion, 7);
}));

test("findKit falls back to the server kit", tmp((d) => {
  const k = findKit(d);
  assert.equal(k.source, "server");
  assert.equal(k.sdkDir, SERVER_SDK);
  assert.equal(typeof k.maxApiVersion, "number");
}));

test("kitBanner warns when the two kits differ", tmp((d) => {
  fakeSdk(d, { "validate.mjs": "" });
  writeFileSync(join(d, "contract.json"), JSON.stringify({ maxApiVersion: 7 }));
  const b = kitBanner(findKit(d));
  assert.match(b, /warning:/);
  assert.match(b, /7/);
}));

test("childEnv drops the blocked names, inherited or passed", () => {
  process.env.KINO_SDK_NO_SANDBOX = "1";
  try {
    const e = childEnv({ KINO_SEAL_PUBLIC_KEY: "x", KINO_TYPE: "movie", PATH: "evil", KINO_TMDB_KEY: "k" });
    assert.equal(e.KINO_SDK_NO_SANDBOX, undefined);
    assert.equal(e.KINO_SEAL_PUBLIC_KEY, undefined);
    assert.equal(e.KINO_TMDB_KEY, undefined);
    assert.equal(e.KINO_TYPE, "movie");
    assert.equal(e.PATH, process.env.PATH);
  } finally { delete process.env.KINO_SDK_NO_SANDBOX; }
});

test("runKit kills a script that never exits", tmp(async (d) => {
  const kit = fakeSdk(d, { "hang.mjs": "setInterval(()=>{},1000)" });
  const t = Date.now();
  const r = await runKit(kit, "hang", [], { cwd: d, timeoutMs: 300 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t < 5000);
}));

test("runKit passes a path with spaces as one argument", tmp(async (d) => {
  const kit = fakeSdk(d, { "echo.mjs": "console.log(JSON.stringify(process.argv.slice(2)))" });
  const r = await runKit(kit, "echo", ["a b\\c d"], { cwd: d });
  assert.deepEqual(JSON.parse(r.output), ["a b\\c d"]);
  assert.equal(r.code, 0);
}));

test("runKit feeds input on stdin and closes it", tmp(async (d) => {
  const kit = fakeSdk(d, { "cat.mjs": "process.stdin.pipe(process.stdout)" });
  const r = await runKit(kit, "cat", [], { cwd: d, input: "secret-value" });
  assert.equal(r.output, "secret-value");
  const r2 = await runKit(kit, "cat", [], { cwd: d });
  assert.equal(r2.output, "");
}));

test("cut keeps short text and marks long text", () => {
  assert.equal(cut("abc", 5), "abc");
  assert.ok(cut("x".repeat(10), 5).endsWith("[cut: 5 more characters]"));
});

test("kitResult flags failures and timeouts", () => {
  const kit = { source: "server", sdkDir: "/s", maxApiVersion: 1 };
  assert.equal(kitResult(kit, { code: 0, output: "ok", timedOut: false }).isError, false);
  const t = kitResult(kit, { code: null, output: "", timedOut: true, timeoutMs: 5 });
  assert.equal(t.isError, true);
  assert.match(t.text, /timed out/);
});

test("runKit resolves even when a grandchild keeps the pipes open", tmp(async (d) => {
  const pidFile = join(d, "pid").replace(/\\/g, "/");
  const kit = fakeSdk(d, { "gc.mjs": `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "inherit" });
writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(()=>{},1000);` });
  try {
    const t = Date.now();
    const r = await runKit(kit, "gc", [], { cwd: d, timeoutMs: 300 });
    assert.equal(r.timedOut, true);
    assert.ok(Date.now() - t < 6000);
  } finally {
    if (existsSync(join(d, "pid"))) { try { process.kill(Number(readFileSync(join(d, "pid"), "utf8"))); } catch {} }
  }
}));

test("runKit keeps multi-byte characters split across chunks", tmp(async (d) => {
  const kit = fakeSdk(d, { "utf.mjs": `const b = Buffer.from("ñandú ✓");
process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 100);` });
  const r = await runKit(kit, "utf", [], { cwd: d });
  assert.equal(r.output, "ñandú ✓");
}));

test("runKit caps runaway output and says so", tmp(async (d) => {
  const kit = fakeSdk(d, { "flood.mjs": "const c='x'.repeat(10000);for(let i=0;i<100;i++)process.stdout.write(c)" });
  const r = await runKit(kit, "flood", [], { cwd: d });
  assert.ok(r.output.length < 130000);
  assert.match(r.output, /output truncated: \d+ more characters/);
}));
