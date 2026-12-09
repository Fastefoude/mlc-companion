"use strict";

// Garde unique de la voie reboot privilégiée.
//
// La route /manager/reboot-pi et le déclencheur planifié partagent la même
// instance : une seule demande peut être en vol, quelle que soit son origine.
// Aucune donnée métier, aucun argument et aucun chemin système ne traverse
// cette couche ; elle n'expose pas de voie générique.

function guardError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createRebootGuard({ requestReboot } = {}) {
  if (typeof requestReboot !== "function") {
    throw new TypeError("requestReboot requis");
  }
  let inFlight = false;
  return Object.freeze({
    isInFlight() {
      return inFlight;
    },
    async run() {
      if (inFlight) {
        throw guardError("REBOOT_MUTATION_IN_PROGRESS", "Une demande de reboot est déjà en cours");
      }
      inFlight = true;
      try {
        return await requestReboot();
      } finally {
        inFlight = false;
      }
    },
  });
}

module.exports = { createRebootGuard };
