"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createTelemetryVariableStateStore } = require("../lib/telemetry-variable-state-store");

test("le store d état restaure un succès et remplace atomiquement son fichier", () => {
  const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "serverlog-state-")), "state.json");
  const store = createTelemetryVariableStateStore({ statePath });
  assert.deepEqual(store.read(), { formatVersion: 1, variables: {} });
  const state = { formatVersion: 1, variables: { "studio.serial": { type: "string", lastValue: "A", lastSuccessAt: "2030-01-01T00:00:00.000Z" } } };
  store.write(state);
  assert.deepEqual(createTelemetryVariableStateStore({ statePath }).read(), state);
  assert.equal(fs.existsSync(`${statePath}.staging`), false);
});
