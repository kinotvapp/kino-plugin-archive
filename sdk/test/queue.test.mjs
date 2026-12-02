// node --test test/queue.test.mjs   (Node 18+)
// The music queue (apiVersion 32, capability "queue", contract.kinoQueue): the kit's fake `kino.player.queue` follows the app's
// MusicQueueState and PluginQueueBridge (every case of queue-cases.json, the press-only write gate, the caps that count only the
// plugin's own tracks), `upNext` answers are read as PluginUpNextSource reads them, and validate / run say it the app's way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkOutput, contract, validateManifest } from "../contract.mjs";
import { createKino } from "../kino-shim.mjs";
import { kitCall, kitScreenCall } from "../kit-call.mjs";
import { consentLines, validate } from "../validate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RUN = join(here, "..", "run.mjs");
const Q = contract.kinoQueue;
const cases = JSON.parse(readFileSync(join(here, "queue-cases.json"), "utf8"));

const base = { id: "radio", name: "Radio", version: "1.0.0", entry: "plugin.js", hosts: ["radio.example.com"] };
const manifest = (extra = {}) => ({ ...base, apiVersion: 32, capabilities: ["search", "resolve", "queue"], ...extra });
const make = (extra = {}, opts = {}) => createKino(manifest(extra), { env: {}, ...opts });
const track = (ref) => ({ ref, title: `T ${ref}` });

/** Seeds the fake queue as the cases say: library rows for the album, the plugin's own tracks for the padding. */
function seedCase(shim, seed) {
  shim.queue.seed({
    current: seed.current,
    // An album's rows padding history and upcoming (lh1.., lu1..): never capped, only windowed in list().
    history: [...seed.history, ...Array.from({ length: seed.libraryHistoryCount ?? 0 }, (_, i) => `lh${i + 1}`)],
    upcoming: [
      ...seed.upcoming,
      ...Array.from({ length: seed.libraryUpcomingCount ?? 0 }, (_, i) => `lu${i + 1}`),
      ...Array.from({ length: seed.upcomingCount ?? 0 }, (_, i) => ({ ref: `pad${i + 1}`, own: true })),
    ],
  });
}
const refs = (list) => list.map((e) => e.ref);
const idOf = (q, args) => (args.queueId !== undefined ? args.queueId : [...q.history, q.current, ...q.upcoming].find((e) => e.ref === args.ref).queueId);

test("the contract block carries the numbers the app enforces", () => {
  assert.equal(Q.capability, "queue");
  assert.equal(Q.apiVersion, 32);
  assert.deepEqual(Q.exports, { upNext: "upNext" });
  assert.equal(Q.timeoutMs, 20000);
  assert.equal(contract.timeoutsMs.upNext, 20000);
  assert.equal(Q.maxPerCall, 50);
  assert.equal(Q.maxUpcoming, 500);
  assert.equal(Q.maxHistory, 100);
  assert.equal(Q.maxEmptyUpNext, 3);
  assert.deepEqual(Q.writeFrom, ["screenEvent", "panelAction", "playerSlotAction"]);
  assert.deepEqual(Q.events, ["trackChanged", "queueChanged"]);
  assert.ok(Q.events.every((e) => contract.manifest.panel.playerEvents.includes(e)));
  assert.ok(contract.kinoJobs.forbiddenApis.includes("kino.player"));
});

test("every case in queue-cases.json against the shim", async () => {
  assert.ok(cases.length >= 21);
  for (const c of cases) {
    const shim = make();
    seedCase(shim, c.seed);
    const q = shim.queue;
    for (const [j, op] of c.ops.entries()) {
      const where = `${c.name} / op ${j} ${op.op}`;
      let code = null;
      let returned;
      const args = op.args || {};
      const run = async () => {
        const now = await shim.kino.player.queue.list();
        switch (op.op) {
          case "add": {
            const tracks = args.count ? Array.from({ length: args.count }, (_, i) => track(`n${i + 1}`)) : args.tracks.map(track);
            return shim.kino.player.queue.add(tracks, { position: args.position });
          }
          case "remove": return shim.kino.player.queue.remove(idOf(now, args));
          case "move": return shim.kino.player.queue.move(idOf(now, args), args.toIndex);
          case "playAt": return shim.kino.player.queue.playAt(idOf(now, args));
          case "clear": return shim.kino.player.queue.clear();
          default: throw new Error(`${where}: not a write`);
        }
      };
      if (["add", "remove", "move", "playAt", "clear"].includes(op.op)) {
        try {
          const after = await q.press(run);
          code = "ok";
          returned = after.current.ref;
        } catch (e) {
          code = e.code;
          returned = null;
        }
      } else if (op.op === "next") returned = q.next()?.ref ?? null;
      else if (op.op === "previous") returned = q.previous()?.ref ?? null;
      else if (op.op === "markAsking") q.markAsking();
      else if (op.op === "appendUpNext") q.appendUpNext(args.tracks.map(track));
      else if (op.op === "upNextFailed") q.upNextFailed();
      else if (op.op === "suppress") q.suppressed = args.value;
      else if (op.op === "wants") { /* read below */ } else assert.fail(`${where}: unknown op`);
      const e = op.expect;
      const now = await shim.kino.player.queue.list();
      if (e.code !== undefined) assert.equal(code, e.code, where);
      if (e.returns !== undefined) assert.equal(returned, e.returns, where);
      if (e.current !== undefined) assert.equal(now.current.ref, e.current, where);
      if (e.upcoming !== undefined) assert.deepEqual(refs(now.upcoming), e.upcoming, where);
      if (e.history !== undefined) assert.deepEqual(refs(now.history), e.history, where);
      if (e.upcomingCount !== undefined) assert.equal(now.upcoming.length, e.upcomingCount, where);
      if (e.wants !== undefined) assert.equal(q.wantsUpNext(), e.wants, where);
      if (e.list !== undefined) {
        assert.equal(now.history.length, e.list.history, where);
        assert.equal(now.upcoming.length, e.list.upcoming, where);
        assert.equal(now.historyTotal, e.list.historyTotal, where);
        assert.equal(now.upcomingTotal, e.list.upcomingTotal, where);
        assert.equal(now.history[0].ref, e.list.firstHistory, where);
        assert.equal(now.history.at(-1).ref, e.list.lastHistory, where);
        assert.equal(now.upcoming[0].ref, e.list.firstUpcoming, where);
        assert.equal(now.upcoming.at(-1).ref, e.list.lastUpcoming, where);
      }
    }
  }
});

test("not_playing before seed, and after the queue ends", async () => {
  const shim = make();
  await assert.rejects(shim.kino.player.queue.list(), (e) => e.code === "not_playing" && /none of this plugin's music is playing/.test(e.message));
  await assert.rejects(shim.queue.press(() => shim.kino.player.queue.add([track("a")])), (e) => e.code === "not_playing");
  shim.queue.seed({ current: "c", upcoming: ["u"] });
  assert.equal((await shim.kino.player.queue.list()).current.ref, "c");
  shim.queue.end();
  await assert.rejects(shim.kino.player.queue.list(), (e) => e.code === "not_playing");
});

test("writes refused outside a press, even with playerControl", async () => {
  const shim = make({ capabilities: ["search", "resolve", "queue", "playerControl", "screen"], panel: { label: "Panel" }, screen: { label: "S" } });
  shim.queue.seed({ current: "c", upcoming: ["u1", "u2"] });
  const q = shim.kino.player.queue;
  const refused = (e) => e.code === "not_allowed" && e.message === Q.writeRefusedMessage;
  // No call at all, a playerEvent, a refresh, a screen's open or tick, a change: none is a press.
  await assert.rejects(q.add([track("x")]), refused);
  await assert.rejects(kitCall.run("playerEvent", () => q.clear()), refused);
  await assert.rejects(kitCall.run("panel", () => q.clear()), refused);
  await assert.rejects(kitCall.run("screenEvent", () => kitScreenCall.run({ press: false, tick: false }, () => q.clear())), refused);
  await assert.rejects(kitCall.run("screenEvent", () => kitScreenCall.run({ press: true, tick: true }, () => q.clear())), refused);
  await assert.rejects(kitCall.run("panelAction", () => q.clear()), refused);
  // A press in an export that is not a writer is refused too.
  await assert.rejects(shim.queue.press(() => q.clear(), { as: "search" }), refused);
  assert.deepEqual(refs((await q.list()).upcoming), ["u1", "u2"]);
  // The person's press from each of the three exports writes.
  for (const as of Q.writeFrom) {
    const after = await shim.queue.press(() => q.add([track(`from-${as}`)]), { as });
    assert.equal(after.upcoming.at(-1).ref, `from-${as}`);
  }
  // Reads answer from any call.
  assert.equal((await kitCall.run("playerEvent", () => q.list())).current.ref, "c");
});

test("the grant: no capability, a revoked switch (KINO_QUEUE_REVOKED=1) and a scheduled job all say not_allowed", async () => {
  const none = make({ capabilities: ["search", "resolve"] });
  none.queue.seed({ current: "c" });
  await assert.rejects(none.kino.player.queue.list(), (e) => e.code === "not_allowed" && e.message === Q.notAllowedMessage);
  const off = make({}, { env: { KINO_QUEUE_REVOKED: "1" } });
  off.queue.seed({ current: "c" });
  await assert.rejects(off.queue.press(() => off.kino.player.queue.add([track("a")])), (e) => e.code === "not_allowed" && e.message === Q.notAllowedMessage);
  assert.equal(off.queue.granted(), false);
  const { jobBudget, jobKino } = await import("../job.mjs");
  const live = make();
  live.queue.seed({ current: "c" });
  const inJob = jobKino(live.kino, jobBudget());
  await assert.rejects(Promise.resolve().then(() => inJob.player.queue.list()), (e) => e.code === "not_allowed");
});

test("kino.player follows how vault is gated: present from the plugin's feature apiVersion 32, never below", () => {
  assert.equal(typeof make().kino.player, "object");
  // Present without the capability too (its calls reject), as kino.vault is on every apiVersion 28 Kino.
  assert.equal(typeof make({ capabilities: ["search", "resolve"] }).kino.player, "object");
  const old = createKino({ ...manifest(), apiVersion: 31, capabilities: ["search", "resolve"] }, { env: {} }).kino;
  assert.equal(old.player, undefined);
  // An enhancement for 32 lifts it, as it lifts vault (featureApiVersion).
  const lifted = createKino({ ...manifest(), apiVersion: 30, enhancementsApplied: [32] }, { env: {} }).kino;
  assert.equal(typeof lifted.player, "object");
});

test("the request is checked as the prelude and the bridge check it", async () => {
  const shim = make();
  shim.queue.seed({ current: "c", upcoming: ["u"] });
  const q = shim.kino.player.queue;
  const add = (...a) => shim.queue.press(() => q.add(...a));
  await assert.rejects(add("nope"), (e) => e.code === "invalid_request");
  await assert.rejects(add([]), (e) => e.code === "invalid_request" && /at least one track/.test(e.message));
  await assert.rejects(add([track("a")], { position: "later" }), (e) => e.code === "invalid_request" && /"next" or "end"/.test(e.message));
  await assert.rejects(add([{ title: "no ref" }, { ref: "" }, 5]), (e) => e.code === "invalid_request" && /none of the tracks has a ref/.test(e.message));
  await assert.rejects(add(Array.from({ length: 51 }, (_, i) => track(`n${i}`))), (e) => e.code === "too_many");
  await assert.rejects(shim.queue.press(() => q.remove("")), (e) => e.code === "invalid_request" && /takes a queueId/.test(e.message));
  await assert.rejects(shim.queue.press(() => q.move("q1", 1.5)), (e) => e.code === "invalid_request" && /integer toIndex/.test(e.message));
  // Entries without a ref are skipped and counted; the rest goes in. Ids keep only tmdb, imdb, mbid and isrc.
  const after = await add([{ ref: "ok", title: "  Song  ", artist: "A", runtimeMinutes: 3, ids: { tmdb: 5, imdb: "tt1234567", mbid: "m", isrc: "i", junk: 1 } }, { title: "dropped" }]);
  assert.deepEqual(after.upcoming.at(-1), { queueId: after.upcoming.at(-1).queueId, ref: "ok", title: "Song", artist: "A", runtimeMinutes: 3, ids: { tmdb: 5, imdb: "tt1234567", mbid: "m", isrc: "i" } });
});

test("the caps count only the plugin's own tracks: an album's library rows are never cut", async () => {
  const shim = make();
  const album = Array.from({ length: 600 }, (_, i) => `a${i}`);
  shim.queue.seed({ current: "c", upcoming: album, history: Array.from({ length: 150 }, (_, i) => `h${i}`) });
  let now = await shim.kino.player.queue.list();
  // All kept (the totals); list() sends a window of them (final review M4).
  assert.equal(now.upcomingTotal, 600);
  assert.equal(now.historyTotal, 150);
  assert.equal(shim.queue.state.upcoming.length, 600);
  assert.equal(now.upcoming.length, Q.listUpcoming);
  assert.equal(now.history.length, Q.listHistory);
  // They do not count against the 500 either: 500 of the plugin's own still fit.
  for (let i = 0; i < 10; i++) await shim.queue.press(() => shim.kino.player.queue.add(Array.from({ length: 50 }, (_, k) => track(`own${i}-${k}`))));
  now = await shim.kino.player.queue.list();
  assert.equal(now.upcomingTotal, 1100);
  await assert.rejects(shim.queue.press(() => shim.kino.player.queue.add([track("one-too-many")])), (e) => e.code === "too_many" && /500 upcoming/.test(e.message));
});

test("queueIds are never reused across queues, as the app's process-wide counter (final review M3)", async () => {
  const shim = make();
  shim.queue.seed({ current: "c", history: ["h"], upcoming: ["u"] });
  const old = await shim.kino.player.queue.list();
  const oldIds = [...old.history, old.current, ...old.upcoming].map((e) => e.queueId);
  shim.queue.end();
  shim.queue.seed({ current: "c", history: ["h"], upcoming: ["u"] });
  const now = await shim.kino.player.queue.list();
  const newIds = [...now.history, now.current, ...now.upcoming].map((e) => e.queueId);
  assert.ok(newIds.every((id) => !oldIds.includes(id)), `${oldIds} / ${newIds}`);
  // A stale id addresses nothing in the new queue.
  for (const id of oldIds) await assert.rejects(shim.queue.press(() => shim.kino.player.queue.playAt(id)), (e) => e.code === "not_found");
  // Another plugin's fake queue (another shim) never shares one either.
  const other = make();
  other.queue.seed({ current: "c" });
  assert.ok(![...oldIds, ...newIds].includes((await other.kino.player.queue.list()).current.queueId));
});

test("the list window's numbers are in the contract (final review M4)", () => {
  assert.equal(Q.listUpcoming, 500);
  assert.equal(Q.listHistory, 100);
});

test("upNext's queue is the same window, with the totals (final review M4)", async () => {
  const shim = make();
  shim.queue.seed({ current: "c", history: Array.from({ length: 300 }, (_, i) => `h${i + 1}`) });
  const plugin = { upNext: async ({ queue }) => { shim.queue.last = queue; return null; } };
  await shim.queue.askUpNext(plugin);
  const q = shim.queue.last;
  assert.equal(q.history.length, Q.listHistory);
  assert.equal(q.historyTotal, 300);
  assert.equal(q.history[0].ref, "h201");
  assert.equal(q.history.at(-1).ref, "h300");
  assert.equal(q.upcomingTotal, 0);
});

test("the fake queue records the events a plugin's playerEvent would get", async () => {
  const shim = make();
  shim.queue.seed({ current: "c", upcoming: ["u1", "u2"] });
  shim.queue.events.length = 0;
  shim.queue.next();
  await shim.queue.press(() => shim.kino.player.queue.clear());
  const types = shim.queue.events.map((e) => e.type);
  assert.deepEqual(types, ["trackChanged", "queueChanged"]);
  assert.equal(shim.queue.events[0].track.ref, "u1");
  assert.equal(shim.queue.events[0].index, 1);
  assert.deepEqual(shim.queue.events[1], { type: "queueChanged", reason: "cleared", upcoming: 0, history: 1 });
  assert.ok(Q.queueChangedReasons.includes("cleared"));
});

test("askUpNext applies the answer as the app does and stops after three empty or failed ones", async () => {
  const shim = make();
  shim.queue.seed({ current: "c" });
  let answer = { tracks: [track("x"), { title: "no ref" }] };
  const plugin = { upNext: async ({ current, queue }) => { shim.queue.last = { current, queue }; return typeof answer === "function" ? answer() : answer; } };
  const first = await shim.queue.askUpNext(plugin);
  assert.equal(first.answer, "tracks");
  assert.deepEqual(refs(first.tracks), ["x"]);
  assert.equal(first.dropped, 1);
  assert.equal(shim.queue.last.current.ref, "c");
  assert.equal(shim.queue.last.queue.current.ref, "c");
  // Not asked while upcoming holds something.
  assert.equal((await shim.queue.askUpNext(plugin)).answer, "notAsked");
  shim.queue.next();
  answer = null;
  assert.equal((await shim.queue.askUpNext(plugin)).answer, "empty");
  answer = [track("bare array")];
  assert.equal((await shim.queue.askUpNext(plugin)).answer, "empty");
  answer = () => { throw new Error("boom"); };
  assert.equal((await shim.queue.askUpNext(plugin)).answer, "failed");
  // Three in a row: no more asking.
  assert.equal(shim.queue.wantsUpNext(), false);
  assert.equal((await shim.queue.askUpNext(plugin)).answer, "notAsked");
  // A plugin without the export is never asked.
  const bare = make();
  bare.queue.seed({ current: "c" });
  assert.equal((await bare.queue.askUpNext({})).answer, "notAsked");
  // A switched-off plugin is never asked.
  const off = make({}, { env: { KINO_QUEUE_REVOKED: "1" } });
  off.queue.seed({ current: "c" });
  assert.equal((await off.queue.askUpNext(plugin)).answer, "notAsked");
});

test("an upNext answer is cut to 50 and counted, as PluginUpNextSource does", () => {
  const m = validateManifest(JSON.stringify(manifest())).manifest;
  const many = { tracks: [...Array.from({ length: 60 }, (_, i) => track(`t${i}`)), { title: "no ref" }] };
  const { value, drops } = checkOutput("upNext", many, m);
  assert.equal(value.tracks.length, 50);
  assert.equal(value.dropped, 11);
  assert.ok(drops.some((d) => /11/.test(d)), drops.join("\n"));
  assert.deepEqual(checkOutput("upNext", null, m).value, { tracks: [], dropped: 0 });
  assert.deepEqual(checkOutput("upNext", [track("a")], m).value, { tracks: [], dropped: 0 });
  assert.deepEqual(checkOutput("upNext", { tracks: "no" }, m).value, { tracks: [], dropped: 0 });
});

test("a manifest with queue below 32 or without resolve is refused with the Kotlin message", () => {
  const ok = validateManifest(JSON.stringify(manifest()));
  assert.equal(ok.ok, true, ok.message);
  const old = validateManifest(JSON.stringify(manifest({ apiVersion: 31 })));
  assert.equal(old.ok, false);
  assert.equal(old.message, 'The "queue" capability needs apiVersion 32');
  const noResolve = validateManifest(JSON.stringify(manifest({ capabilities: ["search", "queue"] })));
  assert.equal(noResolve.ok, false);
  assert.equal(noResolve.field, "capabilities");
  assert.equal(noResolve.message, 'The "queue" capability needs "resolve": only a plugin that plays music or podcasts has a queue');
  assert.equal(noResolve.message, Q.needsResolveMessage);
  // Beside a standalone set (it plays nothing) the same message.
  const standalone = validateManifest(JSON.stringify(manifest({ capabilities: ["lyrics", "queue"] })));
  assert.equal(standalone.message, Q.needsResolveMessage);
  // An apiVersion 30 plugin adds it for a Kino that knows it.
  const enhanced = validateManifest(JSON.stringify({ ...manifest({ apiVersion: 30, capabilities: ["search", "resolve"] }), enhancements: { 32: { capabilities: ["queue"] } } }));
  assert.equal(enhanced.ok, true, enhanced.message);
  assert.ok(enhanced.manifest.capabilities.includes("queue"));
  assert.deepEqual(contract.capabilities.optionalExports.queue, ["upNext"]);
});

const PLUGIN = `
export async function search() { return { items: [] }; }
export async function resolve() { return { url: "https://radio.example.com/a.mp3" }; }
export async function upNext({ current, queue }) {
  const out = [];
  for (let i = 0; i < 60; i++) out.push({ ref: current.ref + "-" + i, title: "Next " + i, artist: "Band" });
  out.push({ title: "no ref" });
  return { tracks: out };
}
`;
function pluginDir(extra = {}, source = PLUGIN) {
  const dir = mkdtempSync(join(tmpdir(), "kino-queue-"));
  writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify(manifest(extra)));
  writeFileSync(join(dir, "plugin.js"), source);
  return dir;
}

test("validate reports the queue consent line and an upNext answer over 50", async () => {
  const m = validateManifest(JSON.stringify(manifest())).manifest;
  const line = consentLines(m).find((l) => l.text === Q.consentLine.es);
  assert.deepEqual(line, { text: "Podrá elegir qué suena después y añadir canciones a tu cola", danger: false });
  assert.equal(consentLines(validateManifest(JSON.stringify(manifest({ capabilities: ["search", "resolve"] }))).manifest).some((l) => l.text === Q.consentLine.es), false);
  const dir = pluginDir();
  try {
    const r = await validate(dir, { run: "upNext", args: ["song:1"] });
    assert.equal(r.ok, true, r.problems.join("\n"));
    assert.equal(r.output.tracks.length, 50);
    assert.equal(r.output.dropped, 11);
    assert.ok(r.drops.some((d) => /11/.test(d)), r.drops.join("\n"));
    assert.ok(r.consent.some((l) => l.text === Q.consentLine.es && !l.danger));
    const note = r.notes.find((n) => n.startsWith("queue:"));
    assert.ok(note, r.notes.join("\n"));
    for (const word of ["upNext", "50", "500", "press", "KINO_QUEUE_REVOKED=1", "playerControl"]) assert.ok(note.includes(word), `${word} in ${note}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("run upNext prints the parsed tracks", () => {
  const dir = pluginDir();
  try {
    const ok = spawnSync(process.execPath, [RUN, dir, "upNext", "song:1"], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    const out = JSON.parse(ok.stdout);
    assert.equal(out.tracks.length, 50);
    assert.deepEqual(out.tracks[0], { ref: "song:1-0", title: "Next 0", artist: "Band", still: "", runtimeMinutes: 0 });
    assert.equal(out.dropped, 11);
    assert.match(ok.stderr, /dropped by Kino.*11/);
    // Without the capability the kit says so, as it does for any capability's export.
    const none = pluginDir({ capabilities: ["search", "resolve"] });
    try {
      const bad = spawnSync(process.execPath, [RUN, none, "upNext", "song:1"], { encoding: "utf8" });
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /"queue"/);
    } finally { rmSync(none, { recursive: true, force: true }); }
    const noRef = spawnSync(process.execPath, [RUN, dir, "upNext"], { encoding: "utf8" });
    assert.equal(noRef.status, 2);
    assert.match(noRef.stderr, /upNext needs the ref/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("run playerEvent takes the queue's two events", () => {
  const dir = pluginDir({ panel: { label: "Radio" } }, `${PLUGIN}
export async function playerEvent(event, context) { return { title: event.type, lines: [JSON.stringify(event)] }; }
`);
  try {
    const ok = spawnSync(process.execPath, [RUN, "--raw", dir, "playerEvent", "song:1", "queueChanged", '{"reason":"added","upcoming":3,"history":1}'], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /queueChanged/);
    const bad = spawnSync(process.execPath, [RUN, dir, "playerEvent", "song:1", "nope"], { encoding: "utf8" });
    assert.equal(bad.status, 2);
    for (const t of Q.events) assert.ok(bad.stderr.includes(t), bad.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const NEEDS_KINO_REPO = "needs files of the Kino repo that this template does not have";
test("the generator keeps every limits row of the guide: kino.plugins.setup (apiVersion 30) is one", { skip: NEEDS_KINO_REPO }, async () => {
  const { TABLES } = await import("../guide-tables.mjs");
  const row = TABLES.limits().split("\n").find((r) => r.startsWith("| `kino.plugins.setup` (apiVersion 30) |"));
  assert.equal(row, "| `kino.plugins.setup` (apiVersion 30) | 4 calls in any 10 s (30 for `setupStatus`); 120 s for the person to answer; inputs at most 64 KB; only from a call the person started, never a timer's tick or a background job |");
  // The committed guide is what the generator writes: nothing silently dropped or stale.
  const { render } = await import("../guide-tables.mjs");
  const readme = readFileSync(join(here, "..", "..", "..", "docs", "plugins", "README.md"), "utf8");
  assert.equal(render(readme), readme);
  assert.ok(readme.includes(row));
});

test("the fake queue tells the plugin the first track after seed, as QueuePlayback.announce does", async () => {
  const shim = make();
  shim.queue.seed({ current: "c", history: ["h1", "h2"], upcoming: ["u"] });
  assert.equal(shim.queue.events.length, 1);
  assert.equal(shim.queue.events[0].type, "trackChanged");
  assert.equal(shim.queue.events[0].track.ref, "c");
  assert.equal(shim.queue.events[0].index, 2);
});

test("an upNext answer is a queueChanged upNext even when nothing fits, as the app's onChanged(upNext)", async () => {
  const shim = make();
  shim.queue.seed({ current: "c", upcoming: [] });
  shim.queue.events.length = 0;
  // Fill the plugin's own room: 500 upcoming of its own, then drain the upcoming so upNext may be asked... instead drive appendUpNext directly.
  for (let i = 0; i < 10; i++) await shim.queue.press(() => shim.kino.player.queue.add(Array.from({ length: 50 }, (_, k) => track(`o${i}-${k}`))));
  shim.queue.events.length = 0;
  shim.queue.markAsking();
  shim.queue.appendUpNext([track("late")]);
  assert.deepEqual(shim.queue.events.map((e) => [e.type, e.reason]), [["queueChanged", "upNext"]]);
  assert.equal((await shim.kino.player.queue.list()).upcoming.length, 500);
  // Through askUpNext too.
  const s2 = make();
  s2.queue.seed({ current: "c" });
  s2.queue.events.length = 0;
  await s2.queue.askUpNext({ upNext: async () => ({ tracks: [track("x")] }) });
  assert.deepEqual(s2.queue.events.map((e) => e.reason), ["upNext"]);
});
