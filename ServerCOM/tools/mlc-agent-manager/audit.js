"use strict";

function createMlcAgentConfigurationAudit({ write = (line) => process.stdout.write(line) } = {}) {
  if (typeof write !== "function") throw new TypeError("write requis");
  return {
    record(event) {
      try {
        write(`[mlc-agent-audit] ${JSON.stringify(event)}\n`);
      } catch {
        // L’audit ne divulgue ni erreur d’écriture ni donnée de configuration au client HTTP.
      }
    },
  };
}

module.exports = { createMlcAgentConfigurationAudit };
