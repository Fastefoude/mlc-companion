"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTelemetryVariablesProvider } = require("../lib/telemetry-variables-provider");

test("v2 conserve la collecte quotidienne après redémarrage et publie seulement les changements typés", async () => {
  let now = 0;
  let reads = 0;
  let value = "1";
  let persisted = null;
  const declarationStore = { read: () => ({
    revision: "b".repeat(64),
    configuration: { formatVersion: 2, variables: [
      { key: "studio.serial", type: "string", source: "companion-custom", variableId: "serial", mode: "daily" },
      { key: "studio.program", type: "number", source: "companion-custom", variableId: "program", mode: "on-change" },
    ] },
  }) };
  const reader = { read: async (items) => {
    reads += 1;
    const variables = {};
    for (const item of items) variables[item.key] = item.type === "number" ? Number(value) : value;
    return { variables, errors: [] };
  } };
  const stateStore = { read: () => persisted, write: (state) => { persisted = state; } };
  const provider = createTelemetryVariablesProvider({ declarationStore, reader, stateStore, now: () => now });

  let report = await provider.collect();
  assert.deepEqual(report.monitor.map(({ key, state, value: itemValue }) => ({ key, state, value: itemValue })), [
    { key: "studio.serial", state: "available", value: "1" },
    { key: "studio.program", state: "available", value: 1 },
  ]);
  assert.equal(reads, 1);

  now = 86_399_999;
  value = "2";
  report = await provider.collect();
  assert.equal(reads, 2, "on-change remains polled while daily is not due");
  assert.deepEqual(report.monitor.map(({ key, state, value: itemValue }) => ({ key, state, value: itemValue })), [
    { key: "studio.serial", state: "available", value: "1" },
    { key: "studio.program", state: "available", value: 2 },
  ]);

  const afterRestart = createTelemetryVariablesProvider({ declarationStore, reader, stateStore, now: () => now });
  await afterRestart.collect();
  assert.equal(reads, 3, "restored state avoids a duplicate daily collection");
  now = 86_400_000;
  await afterRestart.collect();
  assert.equal(reads, 4, "daily becomes due exactly 24h after success");
});

test("v2 preserves unavailable daily state and does not turn incompatible values into changes", async () => {
  let now = 0;
  let call = 0;
  const declarationStore = { read: () => ({ revision: "c".repeat(64), configuration: { formatVersion: 2, variables: [{ key: "studio.program", type: "number", source: "companion-custom", variableId: "program", mode: "on-change" }] } }) };
  const reader = { read: async () => {
    call += 1;
    return call === 1 ? { variables: { "studio.program": 1 }, errors: [] }
      : { variables: {}, errors: [{ key: "studio.program", code: "type_incompatible" }] };
  } };
  const provider = createTelemetryVariablesProvider({ declarationStore, reader, stateStore: { read: () => null, write() {} }, now: () => now });
  await provider.collect();
  now = 1;
  const report = await provider.collect();
  assert.deepEqual(report.monitor, [{ key: "studio.program", type: "number", state: "error", readAt: "1970-01-01T00:00:00.001Z", error: "type_incompatible" }]);
});
