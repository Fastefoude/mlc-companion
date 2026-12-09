"use strict";

const express = require("express");
const path = require("node:path");

function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isSecurityInternalStatusRequest(req) {
  return req.path === "/api/network/status"
    && req.headers["x-mlc-internal-caller"] === "security-interface-provider"
    && isLoopbackAddress(req.socket?.remoteAddress);
}

function createApp({
  statusProvider,
  wifiActionProvider = null,
  wifiConfigProvider = null,
  wiredConfigProvider = null,
  authMiddleware = null,
}) {
  if (typeof statusProvider !== "function") {
    throw new TypeError("statusProvider requis");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());
  if (authMiddleware) app.use((req, res, next) => (
    isSecurityInternalStatusRequest(req) ? next() : authMiddleware(req, res, next)
  ));
  app.use(express.static(path.join(__dirname, "public")));

  app.get("/api/network/status", async (_req, res) => {
    try {
      res.json(await statusProvider());
    } catch (error) {
      res.status(500).json({ ok: false, error: error.message });
    }
  });

  if (wifiActionProvider) {
    for (const [endpoint, action] of [
      ["enable", "wifi-enable"],
      ["disable", "wifi-disable"],
    ]) {
      app.post(`/api/network/wifi-local/${endpoint}`, async (_req, res) => {
        try {
          res.json(await wifiActionProvider(action));
        } catch (error) {
          const status = error.code === "NETWORK_MUTATION_BUSY" ? 409 : 500;
          res.status(status).json({
            ok: false,
            error: { code: error.code || "WIFI_ACTION_FAILED", message: error.message },
          });
        }
      });
    }
  }

  if (wifiConfigProvider) {
    app.post("/api/network/wifi-local/config", async (req, res) => {
      try {
        res.json(await wifiConfigProvider(req.body));
      } catch (error) {
        const status = error.code === "WIFI_CONFIG_INVALID" ? 400 : error.code === "NETWORK_MUTATION_BUSY" ? 409 : 500;
        res.status(status).json({
          ok: false,
          error: { code: error.code || "WIFI_CONFIG_FAILED", message: error.message, details: error.details || [] },
        });
      }
    });
  }

  if (wiredConfigProvider) {
    app.post("/api/network/wired/config", async (req, res) => {
      try {
        res.json(await wiredConfigProvider(req.body));
      } catch (error) {
        const status = error.code === "WIRED_CONFIG_INVALID" || error.code === "WIRED_ROLE_UNRESOLVED" ? 400 : error.code === "NETWORK_MUTATION_BUSY" ? 409 : 500;
        res.status(status).json({
          ok: false,
          error: { code: error.code || "WIRED_CONFIG_FAILED", message: error.message, details: error.details || [] },
        });
      }
    });
  }

  app.post(
    [
      "/api/network/wired/apply",
      "/api/network/wifi-ap/apply",
      "/api/network/wired/:role/apply",
      "/api/network/wifi-local/enable",
      "/api/network/wifi-local/disable",
      "/api/network/wifi-local/config",
    ],
    (_req, res) => {
      res.status(501).json({
        ok: false,
        error: {
          code: "MUTATIONS_NOT_AVAILABLE",
          message: "Les mutations réseau sont désactivées jusqu'à l'installation du helper privilégié.",
        },
      });
    }
  );

  return app;
}

module.exports = { createApp };