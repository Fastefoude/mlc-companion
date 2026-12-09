"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  sanitizeProtocolText,
  sanitizeSatPort,
  sanitizeMapping,
} = require("../tools/surface-plus/lib/config-validation");

test("Surface Plus refuse les contrôles et guillemets dans les champs Satellite", () => {
  for (const value of ["pico\nPRESS-KEY 1", "pico\rX", "pico\0X", 'pico" X']) {
    assert.throws(() => sanitizeProtocolText("device_id", value), /invalide/);
  }
  assert.equal(sanitizeProtocolText("device_id", "pico-2_main"), "pico-2_main");
});

test("Surface Plus refuse un port Satellite hors plage au lieu de l’ignorer", () => {
  for (const value of [0, 65536, "abc", 12.5]) {
    assert.throws(() => sanitizeSatPort(value), /sat_port invalide/);
  }
  assert.equal(sanitizeSatPort("16622"), 16622);
});

test("Surface Plus valide chaque action du mapping avant persistance", () => {
  assert.deepEqual(
    sanitizeMapping({
      "ENC1:RIGHT": { key: 12, type: "rotate", direction: 1 },
      "BTN1:DOWN": { key: 13, type: "press", pressed: true },
    }),
    {
      "ENC1:RIGHT": { key: 12, type: "rotate", direction: 1 },
      "BTN1:DOWN": { key: 13, type: "press", pressed: true },
    },
  );
  for (const mapping of [
    [],
    { "BTN1:DOWN": { type: "press", pressed: true } },
    { "BTN1:DOWN": { key: 1, type: "press", pressed: "yes" } },
    { "ENC1:RIGHT": { key: 1, type: "rotate", direction: 0 } },
    { "BAD\nEVENT": { key: 1, type: "press", pressed: true } },
  ]) {
    assert.throws(() => sanitizeMapping(mapping), /mapping invalide/);
  }
});
