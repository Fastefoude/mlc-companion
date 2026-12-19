"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildToolVariablesMonitor } = require("../lib/tool-variables-monitor");

const declarations = [
  { key: "videoproj.on", type: "boolean", label: "Projecteur", unit: "" },
  { key: "videoproj.hours", type: "number", label: "Heures", unit: "h" },
  { key: "companion.version", type: "string", label: "Version", unit: "" },
];

test("le moniteur expose chaque déclaration avec valeur, date réelle et état sans inventer de fraîcheur", () => {
  const report = {
    variables: { "videoproj.on": true, "videoproj.hours": 421 },
    errors: [{ key: "companion.version", code: "variable_introuvable" }],
  };
  assert.deepEqual(buildToolVariablesMonitor({ declarations, report, readAt: "2030-01-15T12:00:00.000Z", now: "2030-01-15T12:00:10.000Z", cadenceSeconds: 30 }), [
    { key: "videoproj.on", label: "Projecteur", type: "boolean", state: "available", readAt: "2030-01-15T12:00:00.000Z", value: true },
    { key: "videoproj.hours", label: "Heures", unit: "h", type: "number", state: "available", readAt: "2030-01-15T12:00:00.000Z", value: 421 },
    { key: "companion.version", label: "Version", type: "string", state: "error", readAt: "2030-01-15T12:00:00.000Z", error: "variable_introuvable" },
  ]);
});

test("le moniteur indique en attente au-delà de la cadence et rejette les rapports hors bornes", () => {
  assert.deepEqual(buildToolVariablesMonitor({ declarations: [declarations[0]], report: { variables: { "videoproj.on": false }, errors: [] }, readAt: "2030-01-15T12:00:00.000Z", now: "2030-01-15T12:00:30.000Z", cadenceSeconds: 30 }), [
    { key: "videoproj.on", label: "Projecteur", type: "boolean", state: "pending", readAt: "2030-01-15T12:00:00.000Z" },
  ]);
  assert.throws(() => buildToolVariablesMonitor({ declarations: Array.from({ length: 65 }, () => declarations[0]), report: { variables: {}, errors: [] }, readAt: "2030-01-15T12:00:00.000Z", now: "2030-01-15T12:00:00.000Z", cadenceSeconds: 30 }), /INVALID/);
});
