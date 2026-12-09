"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createCompanionVariablePublisher,
  mapSnapshotToVariables,
} = require("../lib/companion-variable-publisher");

const SAMPLE_SNAPSHOT = {
  collectedAt: "2026-07-14T13:00:00.000Z",
  cpu: { percentUsed: 34.5, loadAverage1m: 0.71 },
  memory: { percentUsed: 42.1, availableKb: 1048576 },
  temperature: { celsius: 61.2, status: "ok" },
  disk: { percentUsed: 70 },
  uptime: { seconds: 1234 },
  services: {
    servercom: { active: true },
    companion: { active: true },
  },
};

test("mapSnapshotToVariables produit le namespace servercom_health_", () => {
  const vars = mapSnapshotToVariables(SAMPLE_SNAPSHOT);
  assert.equal(vars.servercom_health_cpu_percent, "34.5");
  assert.equal(vars.servercom_health_temperature_state, "ok");
  assert.equal(vars.servercom_health_memory_available_mb, "1024");
  assert.equal(vars.servercom_health_overall_state, "ok");
});

test("publisher n'émet rien quand désactivé", async () => {
  const calls = [];
  const publisher = createCompanionVariablePublisher({
    enabled: false,
    transport: {
      publishVariable: async (name, value) => {
        calls.push([name, value]);
      },
    },
  });

  const status = await publisher.publish(SAMPLE_SNAPSHOT);
  assert.equal(status.enabled, false);
  assert.equal(status.published, 0);
  assert.deepEqual(calls, []);
});

test("publisher envoie uniquement les valeurs modifiées + heartbeat", async () => {
  const calls = [];
  let now = 0;

  const publisher = createCompanionVariablePublisher({
    enabled: true,
    heartbeatMs: 30000,
    now: () => now,
    transport: {
      publishVariable: async (name, value) => {
        calls.push([name, value]);
      },
    },
  });

  await publisher.publish(SAMPLE_SNAPSHOT);
  const firstCount = calls.length;
  assert.ok(firstCount > 5);

  await publisher.publish(SAMPLE_SNAPSHOT);
  assert.equal(calls.length, firstCount);

  now = 31000;
  await publisher.publish(SAMPLE_SNAPSHOT);
  assert.equal(calls.length, firstCount + 1);
});

test("publisher capture une erreur transport sans throw", async () => {
  const publisher = createCompanionVariablePublisher({
    enabled: true,
    transport: {
      publishVariable: async () => {
        throw new Error("down");
      },
    },
  });

  const status = await publisher.publish(SAMPLE_SNAPSHOT);
  assert.equal(status.ok, false);
  assert.match(status.lastError || "", /down/);
});
