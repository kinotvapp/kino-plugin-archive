// node --test plugins/sdk/test/kino-haptics.test.mjs   (Node 18+)
// kino.haptics (additive, no new apiVersion): the kit checks a call as Kino does, logs it and answers true; a job and sign() can't.
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract } from "../contract.mjs";
import { createKino, signingLane } from "../kino-shim.mjs";
import { jobBudget, jobKino } from "../job.mjs";

const manifest = { id: "buzz-demo", name: "Buzz", version: "1.0.0", apiVersion: 1, entry: "plugin.js", hosts: ["example.com"], capabilities: ["search", "resolve"] };
const fresh = (opts = {}) => createKino(manifest, { env: {}, ...opts }).kino;
const code = (p) => p.then(() => "resolved", (e) => e.code);

test("a pulse and a pattern resolve true; long pulses are clamped, so they stay under the total", async () => {
  assert.equal(contract.additiveFromApp["kino.haptics.vibrate"], "1.1.2");
  const kino = fresh();
  assert.equal(kino.haptics.available, true);
  assert.equal(await kino.haptics.vibrate(30), true);
  assert.equal(await kino.haptics.vibrate([0, 30, 60, 30], { strength: 7 }), true);
  assert.equal(await kino.haptics.vibrate(Array(10).fill(9000), { strength: NaN }), true);
});

test("bad_args", async () => {
  const kino = fresh();
  for (const bad of [undefined, "30", {}, NaN, 0, [], [0, 0], [30, "a"], Array(21).fill(1), Array(11).fill(500)]) {
    assert.equal(await code(kino.haptics.vibrate(bad)), "bad_args", String(bad));
  }
});

test("the 11th call within a second is rate_limited, and the window slides", async () => {
  let t = 0;
  const kino = fresh({ now: () => t });
  for (let i = 0; i < 10; i++) assert.equal(await kino.haptics.vibrate(10), true);
  t = 999;
  assert.equal(await code(kino.haptics.vibrate(10)), "rate_limited");
  t = 1000;
  assert.equal(await kino.haptics.vibrate(10), true);
});

test("sign() and a scheduled job refuse it and see no motor", async () => {
  for (const kino of [signingLane(fresh()), jobKino(fresh(), jobBudget())]) {
    assert.equal(kino.haptics.available, false);
    assert.equal(await code(kino.haptics.vibrate(30)), "not_allowed");
  }
});
