"use strict";

const express = require("express");
const path = require("node:path");

function createApp({ statusProvider, rotationProvider = null, sleepProvider = null, authMiddleware = null }) {
  if (typeof statusProvider !== "function") {
    throw new TypeError("statusProvider requis");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());
  if (authMiddleware) app.use(authMiddleware);
  app.use(express.static(path.join(__dirname, "public")));

  app.get("/api/display/status", async (_req, res) => {
    try {
      res.json(await statusProvider());
    } catch (error) {
      const status = error.code === "DISPLAY_CONFIG_NOT_READY" ? 409 : 500;
      res.status(status).json({ ok: false, error: { code: error.code || "DISPLAY_STATUS_FAILED", message: error.message, details: error.details || [] } });
    }
  });

  if (rotationProvider) {
    app.post("/api/display/rotation", async (req, res) => {
      try {
        res.json(await rotationProvider(req.body));
      } catch (error) {
        const status = error.code === "DISPLAY_ROTATION_INVALID" || error.code === "DISPLAY_CONFIG_INVALID" ? 400 : 500;
        res.status(status).json({ ok: false, error: { code: error.code || "DISPLAY_ROTATION_FAILED", message: error.message, details: error.details || [] } });
      }
    });
  }

  if (sleepProvider) {
    app.post("/api/display/sleep", async (req, res) => {
      try {
        res.json(await sleepProvider(req.body));
      } catch (error) {
        const status = error.code === "DISPLAY_SLEEP_INVALID" || error.code === "DISPLAY_CONFIG_INVALID" ? 400 : 500;
        res.status(status).json({ ok: false, error: { code: error.code || "DISPLAY_SLEEP_FAILED", message: error.message, details: error.details || [] } });
      }
    });
  }

  return app;
}

module.exports = { createApp };