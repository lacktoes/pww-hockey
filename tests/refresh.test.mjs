// Rules for the site's Refresh button (worker/refresh-worker.js). Run: node tests/refresh.test.mjs
import assert from "node:assert/strict";
import "../worker/refresh-worker.js";
const { decide, MIN_GAP_MS, SETTLE_MS } = globalThis.__pwwRefresh;

const H = 3600e3, M = 60e3;
const now = Date.parse("2026-12-14T03:00:00Z");   // Monday 1pm Brisbane

// 1. Within 30 minutes of the last update: hidden, even with a game on
let d = decide({ now, dataAsOf: now - 20 * M, games: [{ start: now - H, state: "LIVE" }] });
assert.equal(d.show, false); assert.equal(d.reason, "fresh"); assert.equal(d.until, now + 10 * M);

// ... or of the last run (a click or cron-job.org run that hasn't published yet)
d = decide({ now, dataAsOf: now - 2 * H, lastRunAt: now - 5 * M, games: [{ start: now - H, state: "LIVE" }] });
assert.equal(d.reason, "fresh");

// 2. A run queued or in progress: hidden
d = decide({ now, dataAsOf: now - 2 * H, running: true, games: [{ start: now - H, state: "LIVE" }] });
assert.equal(d.reason, "running");

// 3. Stale data and a live game: shown
d = decide({ now, dataAsOf: now - 45 * M, games: [{ start: now - H, state: "LIVE" }, { start: now + 2 * H, state: "FUT" }] });
assert.equal(d.show, true); assert.equal(d.reason, "live");

// 4. A game finished after the last update: shown
d = decide({ now, dataAsOf: now - 2 * H, games: [{ start: now - 3 * H, state: "OFF" }] });
assert.equal(d.show, true); assert.equal(d.reason, "finished");

// 5. US overnight: every game final and settled before the last update -> hidden
d = decide({ now, dataAsOf: now - 40 * M, games: [{ start: now - 5 * H, state: "OFF" }, { start: now - 6 * H, state: "OFF" }] });
assert.equal(d.show, false); assert.equal(d.reason, "no-games");

// 6. Only future games today (e.g. Brisbane morning before puck drop): hidden
d = decide({ now, dataAsOf: now - 10 * H, games: [{ start: now + H, state: "FUT" }, { start: now - 20 * H, state: "OFF" }] });
assert.equal(d.reason, "no-games");

// 7. The settle window edge: a game that started SETTLE_MS before the update counts as fetched
d = decide({ now, dataAsOf: now - H, games: [{ start: now - H - SETTLE_MS, state: "OFF" }] });
assert.equal(d.show, false);
d = decide({ now, dataAsOf: now - H, games: [{ start: now - H - SETTLE_MS + M, state: "OFF" }] });
assert.equal(d.show, true);

// 8. NHL feed unreadable: the 30-minute rule still applies, otherwise allowed
assert.equal(decide({ now, dataAsOf: now - 10 * M, games: null }).show, false);
assert.equal(decide({ now, dataAsOf: now - 31 * M, games: null }).show, true);

// 9. Exactly 30 minutes is allowed
assert.equal(decide({ now, dataAsOf: now - MIN_GAP_MS, games: [{ start: now - H, state: "LIVE" }] }).show, true);

console.log("refresh tests passed");
