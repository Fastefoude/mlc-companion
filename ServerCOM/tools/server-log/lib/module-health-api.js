"use strict";

const crypto = require("node:crypto");
const { mapSnapshotToVariables } = require("./companion-variable-publisher");

function isLoopbackRequest(req) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress);
}

function hasValidModuleApiToken(req, apiToken) {
  if (!apiToken) return false;
  const authorization = String(req.headers.authorization || "");
  if (!authorization.startsWith("Bearer ")) return false;

  const received = Buffer.from(authorization.slice(7), "utf8");
  const expected = Buffer.from(apiToken, "utf8");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

function createModuleApiAuthMiddleware({ apiToken = "" } = {}) {
  return function requireModuleApiAuth(req, res, next) {
    if (isLoopbackRequest(req)) return next();
    if (!apiToken) {
      return res.status(503).json({
        ok: false,
        error: { code: "MODULE_API_UNAVAILABLE", message: "API module non configurée" },
      });
    }
    if (!hasValidModuleApiToken(req, apiToken)) {
      return res.status(401).json({
        ok: false,
        error: { code: "MODULE_API_AUTH_REQUIRED", message: "Authentification de service requise" },
      });
    }
    return next();
  };
}

function createModuleHealthResponse(snapshot) {
  const variables = mapSnapshotToVariables(snapshot);
  return {
    version: 1,
    collectedAt: String(snapshot?.collectedAt || ""),
    health: {
      cpuPercent: variables.servercom_health_cpu_percent,
      cpuLoad1m: variables.servercom_health_cpu_load_1m,
      memoryPercent: variables.servercom_health_memory_percent,
      memoryAvailableMb: variables.servercom_health_memory_available_mb,
      temperatureC: variables.servercom_health_temperature_c,
      temperatureState: variables.servercom_health_temperature_state,
      diskPercent: variables.servercom_health_disk_percent,
      uptimeSeconds: variables.servercom_health_uptime_seconds,
      overallState: variables.servercom_health_overall_state,
      updatedAt: variables.servercom_health_updated_at,
    },
  };
}

module.exports = {
  createModuleApiAuthMiddleware,
  createModuleHealthResponse,
  isLoopbackRequest,
};
