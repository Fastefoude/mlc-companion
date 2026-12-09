"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createWifiConfigProvider } = require("../lib/wifi-config-provider");

const valid = {
  ssid: "MON_WIFI_CACHE",
  hidden: true,
  passphrase: "secret123",
  channel: 7,
  country: "FR",
  apAddress: "10.0.0.1/24",
  dhcp: { start: "10.0.0.50", end: "10.0.0.60", lease: "12h" },
  clientDns: ["8.8.8.8"],
};

test("wifiConfigProvider valide puis applique sans exposer la passphrase", async () => {
  const calls = [];
  const provider = createWifiConfigProvider({
    privilegedClient: { run: async (action, payload) => { calls.push({ action, payload }); return { ok: true, changed: true }; } },
    statusProvider: async () => ({ ok: true, wifiLocal: { state: "ON" } }),
    settleMs: 0,
  });

  const result = await provider(valid);

  assert.equal(calls[0].action, "wifi-config");
  assert.equal(calls[0].payload.passphrase, "secret123");
  assert.equal(JSON.stringify(result).includes("secret123"), false);
  assert.equal(result.status.wifiLocal.state, "ON");
});

test("wifiConfigProvider refuse une configuration invalide avant le helper", async () => {
  const provider = createWifiConfigProvider({
    privilegedClient: { run: async () => { throw new Error("ne doit pas être appelé"); } },
    statusProvider: async () => ({ ok: true }),
    settleMs: 0,
  });

  await assert.rejects(
    () => provider({ ...valid, channel: 99 }),
    (error) => error.code === "WIFI_CONFIG_INVALID"
  );
});
