"use strict";

const { createMutationLock } = require("./mutation-lock");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createWifiActionProvider({
  privilegedClient,
  statusProvider,
  mutationLock = createMutationLock(),
  settleMs = 1200,
}) {
  if (!privilegedClient || typeof privilegedClient.run !== "function") {
    throw new TypeError("privilegedClient requis");
  }
  if (typeof statusProvider !== "function") {
    throw new TypeError("statusProvider requis");
  }

  return async function runWifiAction(action) {
    return mutationLock.run(action, async () => {
      const helper = await privilegedClient.run(action, {});
      if (settleMs > 0) await wait(settleMs);
      const status = await statusProvider();
      return { ok: true, action, changed: Boolean(helper.changed), status };
    });
  };
}

module.exports = { createWifiActionProvider };
