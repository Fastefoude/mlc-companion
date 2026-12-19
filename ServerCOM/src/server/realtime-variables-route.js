"use strict";

const TOKEN = /^[a-f0-9]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const VERSION = /^[\x20-\x7e]{1,128}$/;
const VARIABLE_KEY = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/;
const SENSITIVE_KEY = /(?:token|code|key|secret|password|credential|authorization|auth|cookie|certificate)/i;
const MAX_BYTES = 2 * 1024;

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
  const result = { formatVersion: 2, collectedAt: value.collectedAt, variables, toolVariables: value.monitor };
  return Buffer.byteLength(JSON.stringify(result), "utf8") <= MAX_BYTES ? result : null;
}

function unavailable(res) {
  return res.status(503).json({ ok: false, error: { code: "REALTIME_VARIABLES_UNAVAILABLE" } });
}

function registerRealtimeVariablesRoute(app, { verifyToken, provider } = {}) {
  app.get("/api/telemetry/v1/realtime-variables", async (req, res) => {
    const token = bearerToken(req.headers?.authorization);
    if (!token) return res.status(401).json({ ok: false, error: { code: "REALTIME_VARIABLES_AUTH_REQUIRED" } });
    if (typeof verifyToken !== "function" || !provider || typeof provider.collect !== "function") return unavailable(res);
    try {
      if (await verifyToken(token) !== true) return res.status(401).json({ ok: false, error: { code: "REALTIME_VARIABLES_AUTH_REQUIRED" } });
      const result = project(await provider.collect());
      if (!result) return unavailable(res);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.status(200).json(result);
    } catch {
      return unavailable(res);
    }
  });
}

module.exports = { bearerToken, project, registerRealtimeVariablesRoute };
