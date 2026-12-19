"use strict";

const { createTelemetryStatusResponse } = require("../../tools/server-log/lib/telemetry-status-api");

/**
 * Compose a fresh local telemetry snapshot from the same data sources as
 * server-log. The HTTP route performs the security projection separately.
 */
function createRealtimeVariablesProvider({ metricsCollector, variableProvider } = {}) {
  if (!metricsCollector || typeof metricsCollector.collect !== "function"
    || !variableProvider || typeof variableProvider.collect !== "function") {
    throw new TypeError("metricsCollector et variableProvider sont requis");
  }

  return {
    async collect() {
      const [snapshot, variableReport] = await Promise.all([
        metricsCollector.collect(),
        variableProvider.collect(),
      ]);
      const response = createTelemetryStatusResponse(snapshot, variableReport);
      if (Array.isArray(variableReport.monitor)) response.monitor = variableReport.monitor;
      return response;
    },
  };
}

module.exports = { createRealtimeVariablesProvider };
