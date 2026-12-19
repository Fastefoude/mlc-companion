"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTelemetryVariablesProvider } = require("../lib/telemetry-variables-provider");

test("le provider lit les déclarations Companion, conserve la date réelle et indique une valeur périmée", async () => {
  let reads = 0;
  let currentTime = 1_000;
  const provider = createTelemetryVariablesProvider({
    declarationStore: { read: () => ({ revision: "a".repeat(64), configuration: { cadenceSeconds: 30, variables: [{ key: "companion.version", type: "string" }] } }) },
    reader: { read: async () => { reads += 1; return { variables: { "companion.version": "5.1.0+9684" }, errors: [] }; } },
    now: () => currentTime,
  });

  const available = { variables: { "companion.version": "5.1.0+9684" }, errors: [], monitor: [{ key: "companion.version", type: "string", state: "available", readAt: "1970-01-01T00:00:01.000Z", value: "5.1.0+9684" }] };
  assert.deepEqual(await provider.collect(), available);
  currentTime += 1_000;
  assert.deepEqual(await provider.collect(), available);
  currentTime += 29_000;
  assert.deepEqual(await provider.collect(), { variables: { "companion.version": "5.1.0+9684" }, errors: [], monitor: [{ key: "companion.version", type: "string", state: "available", readAt: "1970-01-01T00:00:31.000Z", value: "5.1.0+9684" }] });
  assert.equal(reads, 2);
});
