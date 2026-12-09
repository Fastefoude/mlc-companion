"use strict";

const { createMutationLock } = require("./mutation-lock");
const { validateWifiConfig } = require("./validators");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createWifiConfigProvider({
  privilegedClient,
  statusProvider,
  mutationLock = createMutationLock(),
  settleMs = 1500,
}) {
  return async function applyWifiConfig(input) {
    const validation = validateWifiConfig(input);
    if (!validation.ok) {
      const error = new Error("Configuration Wi-Fi invalide");
      error.code = "WIFI_CONFIG_INVALID";
      error.details = validation.errors;
      throw error;
    }

    return mutationLock.run("wifi-config", async () => {
      const helper = await privilegedClient.run("wifi-config", validation.value);
      if (settleMs > 0) await wait(settleMs);
      return {
        ok: true,
        action: "wifi-config",
        changed: Boolean(helper.changed),
        status: await statusProvider(),
      };
    });
  };
}

module.exports = { createWifiConfigProvider };
