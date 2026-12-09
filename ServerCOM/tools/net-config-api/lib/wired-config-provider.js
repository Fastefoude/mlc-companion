"use strict";

const { createMutationLock } = require("./mutation-lock");
const { validateWiredConfig } = require("./validators");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createWiredConfigProvider({
  privilegedClient,
  statusProvider,
  mutationLock = createMutationLock(),
  settleMs = 1800,
}) {
  return async function applyWiredConfig(input) {
    const validation = validateWiredConfig(input);
    if (!validation.ok) {
      const error = new Error("Configuration filaire invalide");
      error.code = "WIRED_CONFIG_INVALID";
      error.details = validation.errors;
      throw error;
    }

    return mutationLock.run("wired-config", async () => {
      const before = await statusProvider();
      const role = before.wired?.[validation.value.role];
      if (
        before.wired?.mappingState !== "resolved" ||
        !role?.ifname ||
        role.confidence !== "high"
      ) {
        const error = new Error("Rôle réseau non résolu avec suffisamment de confiance");
        error.code = "WIRED_ROLE_UNRESOLVED";
        throw error;
      }

      const helper = await privilegedClient.run("wired-config", {
        ...validation.value,
        ifname: role.ifname,
      });
      if (settleMs > 0) await wait(settleMs);
      return {
        ok: true,
        action: "wired-config",
        role: validation.value.role,
        changed: Boolean(helper.changed),
        status: await statusProvider(),
      };
    });
  };
}

module.exports = { createWiredConfigProvider };
