"use strict";

const express = require("express");
const path = require("node:path");
const WebSocket = require("ws");
const { extractToken } = require("../auth/lib/middleware");
const { createModuleApiAuthMiddleware, createModuleHealthResponse } = require("./lib/module-health-api");
const { createTelemetryStatusResponse } = require("./lib/telemetry-status-api");

function createServerLogApp(dependencies = {}) {
  const metricsCollector = dependencies.metricsCollector;
  const journalHub = dependencies.journalHub;
  const companionPublisher = dependencies.companionPublisher || null;
  const authMiddleware = dependencies.authMiddleware || null;
  const moduleApiAuthMiddleware = dependencies.moduleApiAuthMiddleware || createModuleApiAuthMiddleware();
  const declarationStore = dependencies.declarationStore || null;
  const telemetryVariablesProvider = dependencies.telemetryVariablesProvider || { collect: async () => ({ variables: {}, errors: [] }) };

  if (!metricsCollector || !journalHub) {
    throw new Error("metricsCollector et journalHub sont requis");
  }

  const app = express();
  app.use(express.json());

  app.get("/api/module/v1/health", moduleApiAuthMiddleware, async (_req, res) => {
    try {
      return res.json(createModuleHealthResponse(await metricsCollector.collect()));
    } catch (_error) {
      return res.status(503).json({
        ok: false,
        error: { code: "MODULE_HEALTH_UNAVAILABLE", message: "Collecte de santé indisponible" },
      });
    }
  });

  app.get("/api/telemetry/v1/status", moduleApiAuthMiddleware, async (_req, res) => {
    try {
      const [snapshot, variableReport] = await Promise.all([
        metricsCollector.collect(),
        telemetryVariablesProvider.collect(),
      ]);
      return res.json(createTelemetryStatusResponse(snapshot, variableReport));
    } catch (_error) {
      return res.status(503).json({
        ok: false,
        error: { code: "TELEMETRY_STATUS_UNAVAILABLE", message: "Collecte de télémétrie indisponible" },
      });
    }
  });

  if (authMiddleware) app.use(authMiddleware);

  app.get("/api/telemetry/v1/monitor", async (_req, res) => {
    try {
      const report = await telemetryVariablesProvider.collect();
      if (!Array.isArray(report?.monitor)) throw new Error("monitor unavailable");
      return res.json({ monitor: report.monitor });
    } catch (_error) {
      return res.status(503).json({ ok: false, error: { code: "TELEMETRY_MONITOR_UNAVAILABLE" } });
    }
  });

  app.get("/api/telemetry/v1/declarations", (_req, res) => {
    if (!declarationStore) {
      return res.status(503).json({ ok: false, error: { code: "TELEMETRY_DECLARATIONS_UNAVAILABLE" } });
    }
    try {
      return res.json(declarationStore.read());
    } catch (_error) {
      return res.status(503).json({ ok: false, error: { code: "TELEMETRY_DECLARATIONS_UNAVAILABLE" } });
    }
  });

  app.put("/api/telemetry/v1/declarations", (req, res) => {
    if (!declarationStore) {
      return res.status(503).json({ ok: false, error: { code: "TELEMETRY_DECLARATIONS_UNAVAILABLE" } });
    }
    try {
      return res.json(declarationStore.replace(req.body));
    } catch (error) {
      if (error?.code === "TELEMETRY_VARIABLE_DECLARATIONS_CONFLICT") {
        return res.status(409).json({
          ok: false,
          error: { code: error.code, currentRevision: error.currentRevision },
        });
      }
      return res.status(400).json({ ok: false, error: { code: "TELEMETRY_VARIABLE_DECLARATIONS_INVALID" } });
    }
  });

  app.use(express.static(path.join(__dirname, "public")));

  app.get("/api/health", async (_req, res) => {
    try {
      const snapshot = await metricsCollector.collect();
      if (companionPublisher) {
        snapshot.companionPublisher = companionPublisher.getStatus();
      }
      return res.json(snapshot);
    } catch (error) {
      return res.status(503).json({
        ok: false,
        error: {
          code: "HEALTH_UNAVAILABLE",
          message: String(error?.message || error || "Erreur de collecte"),
        },
      });
    }
  });

  app.get("/api/log-sources", (_req, res) => {
    return res.json({ sources: journalHub.listLogSources() });
  });

  return app;
}

function attachServerLogWebSocket(server, dependencies = {}) {
  const journalHub = dependencies.journalHub;
  const validateToken = dependencies.validateToken || null;
  if (!journalHub) throw new Error("journalHub est requis");

  const wss = new WebSocket.Server({
    server,
    verifyClient: (info, done) => {
      if (!validateToken) return done(true);
      const token = extractToken(info.req);
      if (!token) return done(false, 401, "Authentification requise");
      Promise.resolve(validateToken(token))
        .then((result) => done(result?.valid === true, result?.valid ? undefined : 401, "Session invalide"))
        .catch(() => done(false, 503, "Service d'authentification indisponible"));
    },
  });

  wss.on("connection", (ws) => {
    let unsubscribe = null;

    ws.send(
      JSON.stringify({
        type: "hello",
        sources: journalHub.listLogSources(),
      })
    );

    ws.on("message", (payload) => {
      let message;
      try {
        message = JSON.parse(String(payload));
      } catch (_error) {
        ws.send(
          JSON.stringify({
            type: "error",
            code: "WS_PAYLOAD_INVALID",
            message: "Payload JSON invalide",
          })
        );
        return;
      }

      if (message?.type !== "subscribe") return;

      const source = journalHub.resolveLogSource(message.source);
      if (!source) {
        ws.send(
          JSON.stringify({
            type: "error",
            code: "LOG_SOURCE_INVALID",
            message: "Source de logs invalide",
          })
        );
        return;
      }

      if (unsubscribe) unsubscribe();
      unsubscribe = journalHub.subscribe(source.key, (line) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "line", source: source.key, line }));
        }
      });

      ws.send(JSON.stringify({ type: "subscribed", source: source.key }));
    });

    ws.on("close", () => {
      if (unsubscribe) unsubscribe();
      unsubscribe = null;
    });
  });

  return wss;
}

module.exports = {
  createServerLogApp,
  attachServerLogWebSocket,
};