"use strict";

const { bearerToken } = require("./reboot-push-route");

const REVISION_PATTERN = /^[a-f0-9]{64}$/;

function sanitiseProjection(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.schemaVersion !== 1 || !REVISION_PATTERN.test(value.revision)
    || !value.configuration || typeof value.configuration !== "object" || Array.isArray(value.configuration)) return null;

  const { enabled, central, device } = value.configuration;
  if (typeof enabled !== "boolean" || !central || typeof central !== "object" || Array.isArray(central)
    || typeof central.baseUrl !== "string" || central.baseUrl.length === 0 || central.baseUrl.length > 2048
    || !device || typeof device !== "object" || Array.isArray(device)
    || !(typeof device.publicId === "string" || device.publicId === null)) return null;

  return {
    schemaVersion: 1,
    revision: value.revision,
    configuration: {
      enabled,
      central: { baseUrl: central.baseUrl },
      device: { publicId: device.publicId },
    },
  };
}

function registerConfigProjectionRoute(app, { verifyToken, projectionClient } = {}) {
  app.get("/api/config-projection", async (req, res) => {
    const token = bearerToken(req.headers?.authorization);
    if (!token) return res.status(401).json({ ok: false, error: { code: "CONFIG_PROJECTION_AUTH_REQUIRED" } });
    if (typeof verifyToken !== "function" || !projectionClient || typeof projectionClient.readProjection !== "function") {
      return res.status(503).json({ ok: false, error: { code: "CONFIG_PROJECTION_UNAVAILABLE" } });
    }
    try {
      if (await verifyToken(token) !== true) {
        return res.status(401).json({ ok: false, error: { code: "CONFIG_PROJECTION_AUTH_REQUIRED" } });
      }
      const projection = sanitiseProjection(await projectionClient.readProjection());
      if (!projection) throw new Error("CONFIG_PROJECTION_INVALID");
      return res.status(200).json({ ok: true, projection });
    } catch {
      return res.status(503).json({ ok: false, error: { code: "CONFIG_PROJECTION_UNAVAILABLE" } });
    }
  });
}

module.exports = { registerConfigProjectionRoute, sanitiseProjection };
