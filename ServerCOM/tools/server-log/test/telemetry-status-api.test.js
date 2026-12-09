"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createTelemetryStatusResponse } = require("../lib/telemetry-status-api");

const snapshot = {
  ok: true,
  collectedAt: "2026-11-30T20:00:00.000Z",
  host: { hostname: "mlc-beta", os: "Linux 6.6.51-v8+", arch: "arm64" },
  cpu: { percentUsed: 34.5, loadAverage1m: 0.71 },
  memory: { percentUsed: 42.1, availableKb: 1048576 },
  temperature: { celsius: 61.2, status: "ok" },
  disk: { percentUsed: 70 },
  uptime: { seconds: 1234 },
  services: {
    servercom: { active: true },
    companion: { active: false },
  },
};

test("le producteur émet le contrat typé consommable par mlc-agent", () => {
  assert.deepEqual(
    createTelemetryStatusResponse(snapshot, {
      variables: { "companion.version": "5.1.0+9684" },
      errors: [],
    }),
    {
      formatVersion: 1,
      collectedAt: "2026-11-30T20:00:00.000Z",
      host: "mlc-beta",
      services: {
        servercom: { state: "active" },
        companion: { state: "inactive" },
      },
      health: {
        cpuPercent: 34.5,
        cpuLoad1m: 0.71,
        memoryPercent: 42.1,
        memoryAvailableMb: 1024,
        temperatureC: 61.2,
        temperatureState: "ok",
        diskPercent: 70,
        overallState: "critical",
      },
      variables: { "companion.version": "5.1.0+9684", systemBootedAt: "2026-11-30T19:39:26.000Z" },
      errors: [],
    }
  );
});

test("le producteur remplace un hostname absent ou non admissible sans perdre les états de service", () => {
  for (const hostname of [undefined, "mlc\ninvalid"]) {
    const telemetry = createTelemetryStatusResponse({
      ...snapshot,
      host: { hostname },
      services: {
        servercom: { active: true },
        companion: { active: false },
        other: {},
      },
    });

    assert.equal(telemetry.host, "unknown");
    assert.deepEqual(telemetry.services, {
      servercom: { state: "active" },
      companion: { state: "inactive" },
      other: { state: "unknown" },
    });
  }
});

test("le producteur remonte la date ISO du dernier démarrage dans les variables existantes", () => {
  const telemetry = createTelemetryStatusResponse({
    ...snapshot,
    collectedAt: "2030-01-31T00:00:00.000Z",
    uptime: { seconds: 7 * 24 * 60 * 60 },
  }, { variables: { "companion.version": "5.1.0" }, errors: [] });

  assert.equal(telemetry.variables.systemBootedAt, "2030-01-24T00:00:00.000Z");
  assert.equal(telemetry.variables["companion.version"], "5.1.0");
});