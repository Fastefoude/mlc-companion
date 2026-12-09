"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createWifiActionProvider } = require("../lib/wifi-action-provider");

test("wifiActionProvider exécute le helper puis retourne le statut rafraîchi", async () => {
  const calls = [];
  const provider = createWifiActionProvider({
    privilegedClient: { run: async (action) => { calls.push(action); return { ok: true, changed: true }; } },
    statusProvider: async () => ({ ok: true, wifiLocal: { state: "OFF" } }),
    settleMs: 0,
  });

  const result = await provider("wifi-disable");

  assert.deepEqual(calls, ["wifi-disable"]);
  assert.equal(result.ok, true);
  assert.equal(result.action, "wifi-disable");
  assert.equal(result.status.wifiLocal.state, "OFF");
});
