"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTelemetryVariablesProvider } = require("../lib/telemetry-variables-provider");

test("le provider lit les déclarations Companion et conserve le rapport durant la cadence", async () => {
  let reads = 0;
  let currentTime = 1_000;
  const provider = createTelemetryVariablesProvider({
    declarationStore: { read: () => ({ revision: "a".repeat(64), configuration: { cadenceSeconds: 30, variables: [{ key: "companion.version" }] } }) },
    reader: { read: async () => { reads += 1; return { variables: { "companion.version": "5.1.0+9684" }, errors: [] }; } },
    now: () => currentTime,
  });

  assert.deepEqual(await provider.collect(), { variables: { "companion.version": "5.1.0+9684" }, errors: [] });
  currentTime += 1_000;
  assert.deepEqual(await provider.collect(), { variables: { "companion.version": "5.1.0+9684" }, errors: [] });
  assert.equal(reads, 1);
});
