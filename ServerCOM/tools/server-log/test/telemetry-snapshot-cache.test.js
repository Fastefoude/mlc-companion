"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createCachedMetricsCollector } = require("../lib/metrics-collector");

test("le cache Server Log lance une seule collecte pour une rafale simultanée", async () => {
  let collectCalls = 0;
  let resolveCollection;
  const pendingCollection = new Promise((resolve) => {
    resolveCollection = resolve;
  });
  const sourceCollector = {
    collect: async () => {
      collectCalls += 1;
      return pendingCollection;
    },
  };
  const cachedCollector = createCachedMetricsCollector({
    collector: sourceCollector,
    ttlMs: 5_000,
    now: () => 1_000,
  });

  const requests = [cachedCollector.collect(), cachedCollector.collect(), cachedCollector.collect()];
  assert.equal(collectCalls, 1);

  resolveCollection({ ok: true, collectedAt: "2026-11-30T20:00:00.000Z" });
  const snapshots = await Promise.all(requests);

  assert.equal(collectCalls, 1);
  assert.deepEqual(snapshots, [
    { ok: true, collectedAt: "2026-11-30T20:00:00.000Z" },
    { ok: true, collectedAt: "2026-11-30T20:00:00.000Z" },
    { ok: true, collectedAt: "2026-11-30T20:00:00.000Z" },
  ]);
});
