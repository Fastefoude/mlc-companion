"use strict";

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
    if (cached && cached.revision === declaration.revision && currentTime - cached.collectedAt < cadenceMs) return cached.report;
    if (pending) return pending;
    pending = Promise.resolve(reader.read(declaration.configuration.variables))
      .then((report) => {
        cached = { revision: declaration.revision, collectedAt: currentTime, report };
        return report;
      })
      .finally(() => { pending = null; });
    return pending;
  }

  return { collect };
}

module.exports = { createTelemetryVariablesProvider };
