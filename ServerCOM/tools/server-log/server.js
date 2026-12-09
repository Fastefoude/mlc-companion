"use strict";

const http = require("node:http");
const path = require("node:path");
const { createCachedMetricsCollector, createMetricsCollector } = require("./lib/metrics-collector");
const { createJournalHub } = require("./lib/journal-stream");
const {
  createCompanionVariablePublisher,
} = require("./lib/companion-variable-publisher");
const { createModuleApiAuthMiddleware } = require("./lib/module-health-api");
const {
  createCompanionTcpTransport,
} = require("./lib/companion-tcp-transport");
const { createSecurityAuthMiddleware, createSecuritySessionValidator } = require("../auth/lib/security-auth");
const { createServerLogApp, attachServerLogWebSocket } = require("./app");
const { createTelemetryVariableDeclarationsStore } = require("./lib/telemetry-variable-declarations-store");
const { createCompanionVariableReader } = require("./lib/companion-variable-reader");
const { createTelemetryVariablesProvider } = require("./lib/telemetry-variables-provider");

const PORT = Number(process.env.LOG_PORT || 3110);
const HOST = process.env.LOG_HOST || "127.0.0.1";

const metricsCollector = createCachedMetricsCollector({
  collector: createMetricsCollector(),
  ttlMs: 2000,
});
const journalHub = createJournalHub();
const companionPublishEnabled = process.env.SERVERLOG_COMPANION_PUBLISH === "1";
const companionTransport = createCompanionTcpTransport({
  host: process.env.COMPANION_REMOTE_HOST || "127.0.0.1",
  port: Number(process.env.COMPANION_REMOTE_PORT || 16759),
  timeoutMs: Number(process.env.COMPANION_REMOTE_TIMEOUT_MS || 800),
});

const companionPublisher = createCompanionVariablePublisher({
  enabled: companionPublishEnabled,
  transport: companionTransport,
});
const moduleApiAuthMiddleware = createModuleApiAuthMiddleware({
  apiToken: process.env.SERVERLOG_MODULE_API_TOKEN || "",
});
const declarationStore = createTelemetryVariableDeclarationsStore({
  configPath: process.env.SERVERLOG_TELEMETRY_VARIABLES_FILE
    || path.join(process.env.SERVERCOM_DATA_DIR || "/var/lib/servercom", "telemetry-variables.json"),
});
const telemetryVariablesProvider = createTelemetryVariablesProvider({
  declarationStore,
  reader: createCompanionVariableReader(),
});

const validationToken = createSecuritySessionValidator();
const app = createServerLogApp({
  metricsCollector,
  journalHub,
  companionPublisher,
  declarationStore,
  telemetryVariablesProvider,
  moduleApiAuthMiddleware,
  authMiddleware: createSecurityAuthMiddleware({ validateToken: validationToken }),
});

const server = http.createServer(app);
attachServerLogWebSocket(server, { journalHub, validateToken: validationToken });

setInterval(async () => {
  try {
    const snapshot = await metricsCollector.collect();
    await companionPublisher.publish(snapshot);
  } catch (_error) {
    // Pas bloquant pour l'API/UI.
  }
}, 2000).unref();

server.listen(PORT, HOST, () => {
  console.log(`[server-log] http://${HOST}:${PORT}`);
});
