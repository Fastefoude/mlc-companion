"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { calculateWifiStatus } = require("../lib/wifi-status");

test("calculateWifiStatus retourne ON lorsque toutes les couches convergent", () => {
  const result = calculateWifiStatus({
    configured: true,
    ownership: {
      networkManagerManaged: false,
      unmanagedRulePresent: true,
    },
    services: {
      networkd: { active: true, enabled: true, failed: false },
      hostapd: { active: true, enabled: true, failed: false },
      dnsmasq: { active: true, enabled: true, failed: false },
    },
    runtime: {
      exists: true,
      up: true,
      carrier: true,
      addresses: ["10.0.0.1/24"],
    },
    apAddress: "10.0.0.1/24",
  });

  assert.equal(result.state, "ON");
  assert.equal(result.desiredState, "enabled");
  assert.deepEqual(result.diagnostics, []);
});

test("calculateWifiStatus retourne DEGRADED lorsque networkd n'est pas activé comme les services AP", () => {
  const result = calculateWifiStatus({
    configured: true,
    ownership: { networkManagerManaged: false, unmanagedRulePresent: true },
    services: {
      networkd: { active: true, enabled: false, failed: false },
      hostapd: { active: true, enabled: true, failed: false },
      dnsmasq: { active: true, enabled: true, failed: false },
    },
    runtime: {
      exists: true,
      up: true,
      carrier: true,
      addresses: ["10.0.0.1/24"],
    },
    apAddress: "10.0.0.1/24",
  });

  assert.equal(result.state, "DEGRADED");
  assert.equal(result.desiredState, "enabled");
  assert.equal(
    result.diagnostics.some(
      (item) => item.code === "WIFI_SERVICE_STATE_INCONSISTENT"
    ),
    true
  );
});

test("calculateWifiStatus retourne OFF quand les services AP sont désactivés mais networkd reste globalement actif", () => {
  const result = calculateWifiStatus({
    configured: false,
    ownership: { networkManagerManaged: false, unmanagedRulePresent: true },
    services: {
      networkd: { active: true, enabled: true, failed: false },
      hostapd: { active: false, enabled: false, failed: false },
      dnsmasq: { active: false, enabled: false, failed: false },
    },
    runtime: { exists: true, up: false, carrier: false, addresses: [] },
    apAddress: null,
  });

  assert.equal(result.state, "OFF");
  assert.equal(result.desiredState, "disabled");
  assert.deepEqual(result.diagnostics, []);
});
