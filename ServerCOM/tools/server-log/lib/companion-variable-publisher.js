"use strict";

function toFixedString(value, digits = 1) {
  if (!Number.isFinite(value)) return "unavailable";
  return Number(value).toFixed(digits).replace(/\.0$/, "");
}

function calculateOverallState(snapshot) {
  const serviceOk = Boolean(snapshot?.services?.servercom?.active) && Boolean(snapshot?.services?.companion?.active);
  const tempState = snapshot?.temperature?.status || "unavailable";
  if (!serviceOk) return "critical";
  if (tempState === "critical") return "critical";
  if (tempState === "warning") return "warning";
  return "ok";
}

function mapSnapshotToVariables(snapshot = {}) {
  const memoryAvailableMb = Number(snapshot?.memory?.availableKb || 0) / 1024;
  return {
    servercom_health_cpu_percent: toFixedString(snapshot?.cpu?.percentUsed),
    servercom_health_cpu_load_1m: toFixedString(snapshot?.cpu?.loadAverage1m, 2),
    servercom_health_memory_percent: toFixedString(snapshot?.memory?.percentUsed),
    servercom_health_memory_available_mb: toFixedString(memoryAvailableMb, 0),
    servercom_health_temperature_c: toFixedString(snapshot?.temperature?.celsius),
    servercom_health_temperature_state: String(snapshot?.temperature?.status || "unavailable"),
    servercom_health_disk_percent: toFixedString(snapshot?.disk?.percentUsed),
    servercom_health_uptime_seconds: toFixedString(snapshot?.uptime?.seconds, 0),
    servercom_health_overall_state: calculateOverallState(snapshot),
    servercom_health_updated_at: String(snapshot?.collectedAt || ""),
  };
}

function createCompanionVariablePublisher(options = {}) {
  const enabled = Boolean(options.enabled);
  const heartbeatMs = Number(options.heartbeatMs || 30000);
  const now = options.now || (() => Date.now());
  const transport = options.transport || {
    publishVariable: async () => {
      throw new Error("transport non configuré");
    },
  };

  let previous = new Map();
  let lastHeartbeatAt = 0;
  let lastError = null;

  async function publish(snapshot) {
    if (!enabled) {
      return { ok: true, enabled: false, published: 0, lastError: null };
    }

    const mapped = mapSnapshotToVariables(snapshot);
    const entries = Object.entries(mapped);
    const changed = entries.filter(([name, value]) => previous.get(name) !== value);
    const heartbeatDue = now() - lastHeartbeatAt >= heartbeatMs;

    const toSend = [...changed];
    if (toSend.length === 0 && heartbeatDue) {
      toSend.push([
        "servercom_health_updated_at",
        mapped.servercom_health_updated_at,
      ]);
    }

    try {
      for (const [name, value] of toSend) {
        await transport.publishVariable(name, value);
      }

      for (const [name, value] of entries) previous.set(name, value);
      if (toSend.length > 0) lastHeartbeatAt = now();
      lastError = null;
      return { ok: true, enabled: true, published: toSend.length, lastError: null };
    } catch (error) {
      lastError = String(error?.message || error || "erreur inconnue");
      return {
        ok: false,
        enabled: true,
        published: 0,
        lastError,
      };
    }
  }

  return {
    publish,
    getStatus() {
      return {
        enabled,
        lastError,
        lastHeartbeatAt,
      };
    },
  };
}

module.exports = {
  calculateOverallState,
  mapSnapshotToVariables,
  createCompanionVariablePublisher,
};
