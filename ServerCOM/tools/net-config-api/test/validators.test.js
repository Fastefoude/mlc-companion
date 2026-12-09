"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { validateWifiConfig } = require("../lib/validators");

test("validateWifiConfig accepte une configuration Wi-Fi locale valide", () => {
  const result = validateWifiConfig({
    ssid: "MON_WIFI_CACHE",
    hidden: true,
    passphrase: "motdepassevalide",
    country: "FR",
    channel: 7,
    apAddress: "10.0.0.1/24",
    dhcp: {
      start: "10.0.0.50",
      end: "10.0.0.60",
      lease: "12h",
    },
    clientDns: ["8.8.8.8"],
  });

  assert.equal(result.ok, true);
  assert.equal(result.value.channel, 7);
});

function validWifi(overrides = {}) {
  return {
    ssid: "MON_WIFI_CACHE",
    hidden: true,
    passphrase: "motdepassevalide",
    country: "FR",
    channel: 7,
    apAddress: "10.0.0.1/24",
    dhcp: { start: "10.0.0.50", end: "10.0.0.60", lease: "12h" },
    clientDns: ["8.8.8.8"],
    ...overrides,
  };
}

test("validateWifiConfig refuse les caractères de contrôle dans le SSID", () => {
  for (const control of ["\n", "\r", "\0", "\x1f", "\x7f"]) {
    const result = validateWifiConfig(validWifi({ ssid: `MLC${control}INJECT` }));
    assert.equal(result.ok, false, `contrôle U+${control.charCodeAt(0).toString(16)} accepté`);
  }
});

test("validateWifiConfig refuse les caractères de contrôle dans la passphrase", () => {
  for (const control of ["\n", "\r", "\0", "\x1f", "\x7f"]) {
    const result = validateWifiConfig(validWifi({ passphrase: `secret12${control}INJECT` }));
    assert.equal(result.ok, false, `contrôle U+${control.charCodeAt(0).toString(16)} accepté`);
  }
});
