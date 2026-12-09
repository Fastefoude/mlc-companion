"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeServiceState } = require("../lib/system-collector");

test("normalizeServiceState conserve unknown pour une commande systemctl indisponible", () => {
  const result = normalizeServiceState({
    active: { stdout: "", code: 127 },
    enabled: { stdout: "", code: 127 },
    failed: { stdout: "", code: 127 },
  });

  assert.equal(result.active, null);
  assert.equal(result.enabled, null);
  assert.equal(result.failed, null);
  assert.equal(result.activeState, "unknown");
  assert.equal(result.enabledState, "unknown");
});

test("normalizeServiceState distingue static de disabled", () => {
  const result = normalizeServiceState({
    active: { stdout: "active\n", code: 0 },
    enabled: { stdout: "static\n", code: 0 },
    failed: { stdout: "active\n", code: 1 },
  });

  assert.equal(result.active, true);
  assert.equal(result.enabled, null);
  assert.equal(result.enabledState, "static");
  assert.equal(result.failed, false);
});
