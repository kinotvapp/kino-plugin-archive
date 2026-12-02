// apiVersion 35 (additive): the kit reads `go.episode` as Kino does (PluginScreenOutput.episodeGoOf), its optional `id` and
// `adult` included.
import { test } from "node:test";
import assert from "node:assert/strict";
import { contract, episodeGoOf } from "../contract.mjs";
import { checkScreenAnswer, checkScreenTree } from "../screen.mjs";
import { noticeGo } from "../notices.mjs";
import { jobBudget, jobKino } from "../job.mjs";

const base = { origin: "o/r", ref: "s", season: 1, episode: 2 };

test("go.episode takes an optional id and adult, as Kino does", () => {
  assert.deepEqual(contract.manifest.screen.goEpisode.fields, ["origin", "ref", "season", "episode", "title", "id", "adult"]);
  assert.equal(contract.manifest.screen.goEpisode.idPattern, contract.output.itemIdPattern);
  assert.deepEqual(episodeGoOf({ ...base, id: "serie-42.x_~", adult: true }, () => {}), { ...base, id: "serie-42.x_~", adult: true });
  assert.deepEqual(episodeGoOf({ ...base, id: null, adult: false }, () => {}), base);
});

test("go.episode drops a bad id or adult, with Kino's reasons", () => {
  const cases = [
    [{ ...base, id: "a b" }, "id must be 1 to 128 of A-Z a-z 0-9 . _ ~ -"],
    [{ ...base, id: "" }, "id must be 1 to 128 of A-Z a-z 0-9 . _ ~ -"],
    [{ ...base, id: "i".repeat(129) }, "id must be 1 to 128 of A-Z a-z 0-9 . _ ~ -"],
    [{ ...base, id: 7 }, "id must be 1 to 128 of A-Z a-z 0-9 . _ ~ -"],
    [{ ...base, adult: "yes" }, "adult must be true or false"],
    [{ ...base, url: "https://x.example/v.m3u8" }, "takes only origin, ref, season, episode, title, id, adult"],
  ];
  for (const [v, why] of cases) {
    const said = [];
    assert.equal(episodeGoOf(v, (w) => said.push(w)), null, JSON.stringify(v));
    assert.deepEqual(said, [why], JSON.stringify(v));
  }
});

// Task 4 (apiVersion 35): the kit's readers accept the go at any apiVersion (additive), and a job may call the doors.
test("validate accepts go.episode and refuses a bad one", () => {
  assert.equal(contract.maxApiVersion, 35);
  assert.equal(contract.apiVersionFromApp["35"], "0.9.94");
  assert.equal(contract.additiveFromApp["go.episode"], "0.9.94");
  assert.ok(contract.manifest.screen.goShapes.includes("episode"));
  assert.ok(contract.kinoNotifications.goKeys.includes("episode"));
  const go = { episode: { ...base, id: "serie-42", title: "Serie" } };
  // Additive: a plugin below 35 (here 14, the first screen) sends it too.
  for (const apiVersion of [14, 35]) {
    const r = checkScreenAnswer({ go }, "es", { apiVersion });
    assert.deepEqual(r.answer?.go, go, String(apiVersion));
    assert.deepEqual(r.dropped, [], String(apiVersion));
    const t = checkScreenTree({ type: "ElevatedButton", key: "ep", labelText: "Ver", onPressed: { go } }, "es", undefined, { apiVersion });
    assert.deepEqual(t.dropped, [], String(apiVersion));
    assert.deepEqual(t.tree.onTap.go, go, String(apiVersion));
  }
  assert.deepEqual(noticeGo(go), go);
  for (const bad of [{ ...base, season: -1 }, { ...base, episode: 0 }, { ...base, origin: "no-slash" }, { ...base, ref: "" }, { ...base, extra: 1 }]) {
    const r = checkScreenAnswer({ go: { episode: bad } }, "es", { apiVersion: 35 });
    assert.equal(r.answer?.go ?? null, null, JSON.stringify(bad));
    assert.ok(r.dropped.some((d) => d.includes("go.episode")), JSON.stringify(bad));
    assert.equal(noticeGo({ episode: bad }), null, JSON.stringify(bad));
  }
});

test("the kit lets a job call kino.plugins.callAll", async () => {
  assert.ok(contract.kinoJobs.availableApis.includes("kino.plugins"));
  assert.equal(contract.additiveFromApp["job.plugins"], "0.9.94");
  const asked = [];
  const kino = {
    apiVersion: 35,
    fetch: async () => ({ text: async () => "" }),
    plugins: {
      call: async (alias, call, arg) => { asked.push(["call", alias, call, arg]); return { ok: 1 }; },
      callAll: async (alias, call, arg, opts) => { asked.push(["callAll", alias, call, arg, opts]); return [{ repo: "a/b", id: "b", name: "B", ok: true, value: [] }, { repo: "a/c", id: "c", name: "C", ok: false, code: "timeout" }]; },
      providers: async (alias) => { asked.push(["providers", alias]); return []; },
      setup: async () => "set up",
      setupStatus: async () => "status",
    },
  };
  const budget = jobBudget({ maxFetches: 3 });
  const said = [];
  const job = jobKino(kino, budget, (l) => said.push(l));
  const all = await job.plugins.callAll("mine", "episodes", { ref: "s" }, { only: ["a/b"] });
  assert.equal(all.length, 2);
  // However many providers answer, a callAll is ONE of the run's requests.
  assert.equal(budget.fetches, 1);
  await job.plugins.providers("mine");
  await job.plugins.call("mine", "episodes", { ref: "s" });
  assert.equal(budget.fetches, 3);
  await assert.rejects(job.plugins.callAll("mine", "episodes", {}), (e) => e.code === "rate_limited");
  assert.equal(budget.exceeded, "cap_fetches");
  assert.deepEqual(asked.map((a) => a[0]), ["callAll", "providers", "call"]);
  // setup / setupStatus stay refused in a job: nobody is there to ask.
  const other = jobKino(kino, jobBudget(), (l) => said.push(l));
  await assert.rejects(other.plugins.setup("a/b"), (e) => e.code === "not_allowed");
  await assert.rejects(other.plugins.setupStatus("a/b"), (e) => e.code === "not_allowed");
  assert.ok(said.some((l) => l.includes("kino.plugins.setup")));
});
