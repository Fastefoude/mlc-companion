"use strict";

const { calculateOverallState } = require("./companion-variable-publisher");

function numberOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function serviceState(active) {
  if (active === true) return "active";
  if (active === false) return "inactive";
  return "unknown";
}

function telemetryHost(value) {
  return typeof value === "string" && /^[\x21-\x7e]{1,253}$/.test(value) ? value : "unknown";
}

function bootedAt(snapshot) {
  const collectedAt = Date.parse(snapshot?.collectedAt);
  const uptimeSeconds = snapshot?.uptime?.seconds;
  if (!Number.isFinite(collectedAt) || !Number.isFinite(uptimeSeconds) || uptimeSeconds < 0) return null;
  return new Date(collectedAt - uptimeSeconds * 1000).toISOString();
}

function createTelemetryStatusResponse(snapshot = {}, variableReport = {}) {
  const services = Object.fromEntries(
    Object.entries(snapshot.services || {}).map(([name, service]) => [name, {
      state: serviceState(service?.active),
    }])
  );
  const variables = { ...(variableReport.variables || {}) };
  const systemBootedAt = bootedAt(snapshot);
  if (systemBootedAt !== null) variables.systemBootedAt = systemBootedAt;

  return {
    formatVersion: 1,
    collectedAt: String(snapshot.collectedAt || ""),
    host: telemetryHost(snapshot.host?.hostname),
    services,
    health: {
      cpuPercent: numberOrNull(snapshot.cpu?.percentUsed),
      cpuLoad1m: numberOrNull(snapshot.cpu?.loadAverage1m),
      memoryPercent: numberOrNull(snapshot.memory?.percentUsed),
      memoryAvailableMb: numberOrNull(
        Number.isFinite(snapshot.memory?.availableKb) ? snapshot.memory.availableKb / 1024 : null
      ),
      temperatureC: numberOrNull(snapshot.temperature?.celsius),
      temperatureState: String(snapshot.temperature?.status || "unavailable"),
      diskPercent: numberOrNull(snapshot.disk?.percentUsed),
      overallState: calculateOverallState(snapshot),
    },
    variables,
    errors: variableReport.errors || [],
  };
}

module.exports = {
  createTelemetryStatusResponse,
};
