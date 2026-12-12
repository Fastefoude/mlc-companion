"use strict";

const TOKEN = /^[a-f0-9]{64}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const VERSION = /^[\x20-\x7e]{1,128}$/;
const MAX_BYTES = 2 * 1024;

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
  if (typeof value.variables["companion.version"] === "string" && VERSION.test(value.variables["companion.version"])) {
    variables["companion.version"] = value.variables["companion.version"];
  }
  const result = { formatVersion: 1, collectedAt: value.collectedAt, variables };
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
