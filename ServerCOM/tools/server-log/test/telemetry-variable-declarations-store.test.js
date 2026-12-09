"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const { createTelemetryVariableDeclarationsStore } = require("../lib/telemetry-variable-declarations-store");

test("le store initialise la version Companion interne, présente sur tous les serveurs", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "serverlog-telemetry-"));
  const store = createTelemetryVariableDeclarationsStore({ configPath: path.join(directory, "telemetry-variables.json") });

  assert.deepEqual(store.read().configuration.variables, [{
    key: "companion.version",
    label: "Version Bitfocus Companion",
    source: "companion-variable",
    connectionLabel: "internal",
    variableId: "version",
    type: "string",
  }]);
});

test("le store persiste atomiquement une liste blanche de Custom Variables Companion validée", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "serverlog-telemetry-"));
  const configPath = path.join(directory, "telemetry-variables.json");
  const store = createTelemetryVariableDeclarationsStore({ configPath });
  const initial = store.read();

  const projection = store.replace({
    expectedRevision: initial.revision,
    configuration: {
      formatVersion: 1,
      cadenceSeconds: 30,
      variables: [
        {
          key: "videoproj.on",
          source: "companion-custom",
          variableId: "Projecteur On",
          type: "boolean",
          label: "Projecteur allumé",
        },
      ],
    },
  });

  assert.deepEqual(projection.configuration, {
    formatVersion: 1,
    cadenceSeconds: 30,
    variables: [
      {
        key: "videoproj.on",
        source: "companion-custom",
        variableId: "Projecteur On",
        type: "boolean",
        label: "Projecteur allumé",
      },
    ],
  });
  assert.deepEqual(store.read(), projection);
  assert.equal(fs.existsSync(`${configPath}.staging`), false);
});

test("le store accepte une variable déclarée par nom de connexion et variable de module", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "serverlog-telemetry-"));
  const store = createTelemetryVariableDeclarationsStore({
    configPath: path.join(directory, "telemetry-variables.json"),
  });
  const initial = store.read();

  const projection = store.replace({
    expectedRevision: initial.revision,
    configuration: {
      formatVersion: 1,
      cadenceSeconds: 30,
      variables: [
        {
          key: "videoproj.lamp_hours",
          source: "companion-variable",
          connectionLabel: "Projecteur Salle A",
          variableId: "lamp_hours",
          type: "number",
        },
      ],
    },
  });

  assert.deepEqual(projection.configuration.variables, [
    {
      key: "videoproj.lamp_hours",
      source: "companion-variable",
      connectionLabel: "Projecteur Salle A",
      variableId: "lamp_hours",
      type: "number",
    },
  ]);
});
