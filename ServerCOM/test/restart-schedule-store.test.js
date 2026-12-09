"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRestartStore, defaultState, MAX_RESULTS } = require("../src/restart/store");

function temporaryStore(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-restart-store-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "restart-schedule.json");
  return { directory, filePath, store: createRestartStore({ filePath }) };
}

const activeWeekly = Object.freeze({
  enabled: true, frequency: "weekly", weekday: 3, time: "03:15", timeZone: "Europe/Paris",
});

test("un fichier absent donne une planification désactivée non dégradée", (t) => {
  const { store } = temporaryStore(t);
  const loaded = store.load();
  assert.equal(loaded.degraded, false);
  assert.equal(loaded.schedule.enabled, false);
  assert.deepEqual(loaded.state, {
    lastCheckedAt: null, lastFiredOccurrence: null, pending: null, results: [],
  });
});

test("la planification et l'état survivent à un redémarrage du processus", (t) => {
  const { store, filePath } = temporaryStore(t);
  const state = {
    lastCheckedAt: "2026-12-08T02:00:00.000Z",
    lastFiredOccurrence: "weekly:2026-12-02:03:15",
    pending: null,
    results: [{
      deviceId: "panel:internalCOM",
      occurrence: "weekly:2026-12-02:03:15",
      scheduledFor: "2026-12-02T02:15:00.000Z",
      state: "dispatched",
      bootIdBefore: "11111111-1111-4111-8111-111111111111",
      recordedAt: "2026-12-02T02:15:01.000Z",
    }],
  };
  store.save({ schedule: activeWeekly, state });

  const reloaded = createRestartStore({ filePath }).load();
  assert.equal(reloaded.degraded, false);
  assert.deepEqual(reloaded.schedule, activeWeekly);
  assert.deepEqual(reloaded.state, state);
  assert.deepEqual(fs.readdirSync(path.dirname(filePath)).filter((name) => name.includes(".tmp")), []);
});

test("un fichier JSON corrompu retombe fail-closed sur désactivé", (t) => {
  const { store, filePath } = temporaryStore(t);
  fs.writeFileSync(filePath, "{ pas du json", "utf8");
  const loaded = store.load();
  assert.equal(loaded.degraded, true);
  assert.equal(loaded.errorCode, "REBOOT_SCHEDULE_STORE_CORRUPT");
  assert.equal(loaded.schedule.enabled, false);
  assert.equal(loaded.state.pending, null);
});

test("un fichier au schéma inconnu ou incohérent est refusé", (t) => {
  const { store, filePath } = temporaryStore(t);
  fs.writeFileSync(filePath, JSON.stringify({
    formatVersion: 1,
    schedule: { ...activeWeekly, unknownField: true },
    state: { lastCheckedAt: null, lastFiredOccurrence: null, pending: null, results: [] },
  }), "utf8");
  assert.equal(store.load().degraded, true);

  fs.writeFileSync(filePath, JSON.stringify({
    formatVersion: 1,
    schedule: activeWeekly,
    state: { lastCheckedAt: "n'importe quoi", lastFiredOccurrence: null, pending: null, results: [] },
  }), "utf8");
  assert.equal(store.load().degraded, true);
});

test("save refuse une planification invalide sans écrire le fichier", (t) => {
  const { store, filePath } = temporaryStore(t);
  assert.throws(() => store.save({
    schedule: { ...activeWeekly, weekday: 9 },
    state: defaultState(),
  }), /jour de semaine invalide/);
  assert.equal(fs.existsSync(filePath), false);
});

test("l'historique durable est borné sans perdre les résultats les plus récents", (t) => {
  const { store } = temporaryStore(t);
  const results = [];
  for (let index = 0; index < MAX_RESULTS + 5; index += 1) {
    results.push({
      deviceId: "panel:internalCOM",
      occurrence: `daily:2026-11-${String((index % 28) + 1).padStart(2, "0")}:03:00`,
      scheduledFor: "2026-11-01T02:00:00.000Z",
      state: "missed",
      code: "REBOOT_SCHEDULE_MISSED",
      recordedAt: "2026-11-01T02:01:00.000Z",
    });
  }
  store.save({ schedule: activeWeekly, state: { ...defaultState(), results } });
  const loaded = store.load();
  assert.equal(loaded.state.results.length, MAX_RESULTS);
  assert.equal(loaded.state.results.at(-1).occurrence, results.at(-1).occurrence);
});
