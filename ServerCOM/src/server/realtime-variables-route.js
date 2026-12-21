"use strict";

const TOKEN = /^[a-f0-9]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const VERSION = /^[\x20-\x7e]{1,128}$/;
const VARIABLE_KEY = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/;
const SENSITIVE_KEY = /(?:token|code|key|secret|password|credential|authorization|auth|cookie|certificate)/i;
const MAX_BYTES = 2 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validToolVariable(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)
    || typeof item.key !== "string" || !VARIABLE_KEY.test(item.key) || SENSITIVE_KEY.test(item.key)
    || !["boolean", "number", "string"].includes(item.type)
    || !["available", "pending", "error"].includes(item.state) || !validInstant(item.readAt)
    || (item.label !== undefined && (typeof item.label !== "string" || item.label.length > 128))
    || (item.unit !== undefined && (typeof item.unit !== "string" || item.unit.length < 1 || item.unit.length > 32))) return false;
  const metadata = [];
  if (item.label !== undefined) metadata.push("label");
  if (item.unit !== undefined) metadata.push("unit");
  const keys = Object.keys(item).sort().join(",");
  if (item.state === "available") {
    if (keys !== ["key", "readAt", "state", "type", "value", ...metadata].sort().join(",") || typeof item.value !== item.type
      || (item.type === "number" && !Number.isFinite(item.value))
      || (item.type === "string" && item.value.length > 1024)) return false;
  } else if (item.state === "pending") {
    if (keys !== ["key", "readAt", "state", "type", ...metadata].sort().join(",")) return false;
  } else if (keys !== ["error", "key", "readAt", "state", "type", ...metadata].sort().join(",") || typeof item.error !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(item.error)) return false;
  return true;
}

function bearerToken(header) {
  if (typeof header !== "string") return null;
  const match = /^Bearer ([a-f0-9]{64})$/.exec(header);
  return match && TOKEN.test(match[1]) ? match[1] : null;
}

function validInstant(value) {
  if (typeof value !== "string" || !ISO_UTC.test(value)) return false;
  const timestamp = Date.parse(value);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
}

function refreshCollection(headers) {
  const requestId = headers?.["x-mlc-refresh-request-id"];
  const deviceId = headers?.["x-mlc-refresh-device-id"];
  const completedAt = headers?.["x-mlc-refresh-completed-at"];
  if (requestId === undefined && deviceId === undefined && completedAt === undefined) return null;
  if (typeof requestId !== "string" || !UUID.test(requestId)
    || typeof deviceId !== "string" || !UUID.test(deviceId)
    || !validInstant(completedAt)) return false;
  return { kind: "daily-refresh", requestId, deviceId, completedAt };
}

function project(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.formatVersion !== 1 || !validInstant(value.collectedAt)
    || !value.variables || typeof value.variables !== "object" || Array.isArray(value.variables)
    || !validInstant(value.variables.systemBootedAt)) return null;
  const variables = { systemBootedAt: value.variables.systemBootedAt };
  if (value.monitor === undefined) {
    if (typeof value.variables["companion.version"] === "string" && VERSION.test(value.variables["companion.version"])) {
      variables["companion.version"] = value.variables["companion.version"];
    }
    const legacy = { formatVersion: 1, collectedAt: value.collectedAt, variables };
    return Buffer.byteLength(JSON.stringify(legacy), "utf8") <= MAX_BYTES ? legacy : null;
  }
  if (!Array.isArray(value.monitor) || value.monitor.length > 64 || !value.monitor.every(validToolVariable)) return null;
  if (new Set(value.monitor.map((item) => item.key)).size !== value.monitor.length) return null;
  const collection = value.collection;
  if (collection !== undefined && (!collection || Object.keys(collection).sort().join(",") !== "completedAt,deviceId,kind,requestId"
    || collection.kind !== "daily-refresh" || !UUID.test(collection.requestId) || !UUID.test(collection.deviceId)
    || !validInstant(collection.completedAt))) return null;
  const result = { formatVersion: 2, collectedAt: value.collectedAt, variables, toolVariables: value.monitor, ...(collection ? { collection } : {}) };
  return Buffer.byteLength(JSON.stringify(result), "utf8") <= MAX_BYTES ? result : null;
}

const UNAVAILABLE_STAGES = Object.freeze({
  DEPENDENCY: "REALTIME_VARIABLES_DEPENDENCY_UNAVAILABLE",
  VERIFICATION: "REALTIME_VARIABLES_VERIFICATION_FAILED",
  REFRESH_HEADERS: "REALTIME_VARIABLES_REFRESH_HEADERS_INVALID",
  PROVIDER: "REALTIME_VARIABLES_PROVIDER_COLLECTION_FAILED",
  PROJECTION: "REALTIME_VARIABLES_PROJECTION_FAILED",
  EXCEPTION: "REALTIME_VARIABLES_EXCEPTION",
});

function unavailable(res, logger, stage) {
  try {
    if (logger && typeof logger.warn === "function") logger.warn("REALTIME_VARIABLES_UNAVAILABLE", stage);
  } catch {
    // Logging must not alter the public response.
  }
  return res.status(503).json({ ok: false, error: { code: "REALTIME_VARIABLES_UNAVAILABLE" } });
}

function registerRealtimeVariablesRoute(app, { verifyToken, provider, logger = console } = {}) {
  app.get("/api/telemetry/v1/realtime-variables", async (req, res) => {
    const token = bearerToken(req.headers?.authorization);
    if (!token) return res.status(401).json({ ok: false, error: { code: "REALTIME_VARIABLES_AUTH_REQUIRED" } });
    if (typeof verifyToken !== "function" || !provider || typeof provider.collect !== "function") {
      return unavailable(res, logger, UNAVAILABLE_STAGES.DEPENDENCY);
    }
    try {
      if (await verifyToken(token) !== true) return res.status(401).json({ ok: false, error: { code: "REALTIME_VARIABLES_AUTH_REQUIRED" } });
    } catch {
      return unavailable(res, logger, UNAVAILABLE_STAGES.VERIFICATION);
    }
    let collection;
    try {
      collection = refreshCollection(req.headers);
    } catch {
      return unavailable(res, logger, UNAVAILABLE_STAGES.EXCEPTION);
    }
    if (collection === false) return unavailable(res, logger, UNAVAILABLE_STAGES.REFRESH_HEADERS);
    let collected;
    try {
      collected = await provider.collect(collection ? { forceDaily: true, collection } : undefined);
    } catch {
      return unavailable(res, logger, UNAVAILABLE_STAGES.PROVIDER);
    }
    let result;
    try {
      result = project(collected);
    } catch {
      return unavailable(res, logger, UNAVAILABLE_STAGES.EXCEPTION);
    }
    if (!result) return unavailable(res, logger, UNAVAILABLE_STAGES.PROJECTION);
    try {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.status(200).json(result);
    } catch {
      return unavailable(res, logger, UNAVAILABLE_STAGES.EXCEPTION);
    }
  });
}

module.exports = { bearerToken, project, registerRealtimeVariablesRoute };
