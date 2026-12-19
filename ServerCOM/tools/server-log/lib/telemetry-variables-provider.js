"use strict";

const { buildToolVariablesMonitor } = require("./tool-variables-monitor");

function createTelemetryVariablesProvider({ declarationStore, reader, now = Date.now } = {}) {
  if (!declarationStore || typeof declarationStore.read !== "function" || !reader || typeof reader.read !== "function") {
    throw new Error("declarationStore et reader sont requis");
  }

  let cached = null;
  let pending = null;

  async function collect() {
    const declaration = declarationStore.read();
    const cadenceMs = declaration.configuration.cadenceSeconds * 1000;
    const currentTime = now();
    if (cached && cached.revision === declaration.revision && currentTime - cached.collectedAt < cadenceMs) {
      return {
        ...cached.report,
        monitor: buildToolVariablesMonitor({ declarations: declaration.configuration.variables, report: cached.report, readAt: cached.readAt, now: new Date(currentTime).toISOString(), cadenceSeconds: declaration.configuration.cadenceSeconds }),
      };
    }
    if (pending) return pending;
    pending = Promise.resolve(reader.read(declaration.configuration.variables))
      .then((report) => {
        const readAt = new Date(currentTime).toISOString();
        cached = { revision: declaration.revision, collectedAt: currentTime, readAt, report };
        return {
          ...report,
          monitor: buildToolVariablesMonitor({ declarations: declaration.configuration.variables, report, readAt, now: readAt, cadenceSeconds: declaration.configuration.cadenceSeconds }),
        };
      })
      .finally(() => { pending = null; });
    return pending;
  }

  return { collect };
}

module.exports = { createTelemetryVariablesProvider };
