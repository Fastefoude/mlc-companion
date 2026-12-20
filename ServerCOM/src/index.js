const path = require("path");
const http = require("http");

const { loadConfig } = require("./config/loadConfig");
const { startTools } = require("./processes/startTools");
const { createRuntimeState } = require("./state/runtimeState");
const { loadProjectIntoState } = require("./project/loadProject");
const { validateProject } = require("./project/validateProject");
const { getSurfaceConfig, getAllPages } = require("./project/projectUtils");
const { createApp } = require("./server/createApp");
const { createClientHub } = require("./ws/clientHub");
const { createSatelliteClient } = require("./satellite/satelliteClient");
const { createSecurityAuthMiddleware, createSecuritySessionValidator } = require("../tools/auth/lib/security-auth");
const { createSecurityLoginClient } = require("./server/security-login-client");
const { attachToolWebSocketProxy, createToolProxy } = require("./server/tool-proxy");
const { resolveRuntimePaths } = require("./lib/runtime-paths");
const { createRebootClient } = require("./server/reboot-client");
const { createRebootGuard } = require("./restart/reboot-guard");
const { createRestartStore } = require("./restart/store");
const { createRestartScheduler } = require("./restart/scheduler");
const { createBootIdentity } = require("./restart/boot-identity");
const { createTelemetryVariableDeclarationsStore } = require("../tools/server-log/lib/telemetry-variable-declarations-store");
const { createCompanionVariableReader } = require("../tools/server-log/lib/companion-variable-reader");
const { createTelemetryVariablesProvider } = require("../tools/server-log/lib/telemetry-variables-provider");
const { createTelemetryVariableStateStore } = require("../tools/server-log/lib/telemetry-variable-state-store");
const { createCachedMetricsCollector, createMetricsCollector } = require("../tools/server-log/lib/metrics-collector");
const { createRealtimeVariablesProvider } = require("./server/realtime-variables-provider");

function main() {
  const baseDir = path.join(__dirname, "..");
  const runtimePaths = resolveRuntimePaths(baseDir);
  const configPath = runtimePaths.configPath;
  const config = loadConfig(configPath);
  const state = createRuntimeState();

  const loadProject = () => {
    try {
      loadProjectIntoState(state, runtimePaths.projectPath);
      state.lastSyncColor = null;
      state.lastSyncPageId = null;
      return true;
    } catch (error) {
      console.error("[PROJECT] Erreur de chargement/validation:", error.message);
      return false;
    }
  };

  if (!loadProject()) process.exit(1);

  let clientHub = null;
  let satelliteClient = null;
  let toolsController = null;
  let shuttingDown = false;
  const validationToken = createSecuritySessionValidator();
  const toolProxy = createToolProxy({
    targets: {
      "/network": { host: "127.0.0.1", port: 3101 },
      "/server-log": { host: "127.0.0.1", port: 3110 },
      "/surface-plus": { host: "127.0.0.1", port: 3120 },
      "/modules": { host: "127.0.0.1", port: 3130 },
      "/display": { host: "127.0.0.1", port: 3140 },
      "/security": { host: "127.0.0.1", port: 3150 },
      "/mlc-agent": { host: "127.0.0.1", port: 3160 },
    },
  });

  // Redémarrage programmable : désactivé/fail-closed par défaut.
  // `restartActivationAuthorized` reste faux tant que l'administrateur n'a pas
  // autorisé explicitement et séparément cette fonctionnalité : une
  // configuration opérateur ne peut donc pas armer un reboot réel.
  const restartActivationAuthorized = false;
  const rebootClient = createRebootClient();
  const rebootGuard = createRebootGuard({ requestReboot: () => rebootClient.requestReboot() });
  const restartStore = createRestartStore({
    filePath: path.join(runtimePaths.stateRoot || baseDir, "restart-schedule.json"),
  });
  const restartScheduler = createRestartScheduler({
    store: restartStore,
    guard: rebootGuard,
    bootIdentity: createBootIdentity(),
    deviceId: config.deviceId,
    activation: restartActivationAuthorized,
  });

  const telemetryVariablesProvider = createTelemetryVariablesProvider({
    declarationStore: createTelemetryVariableDeclarationsStore({
      configPath: process.env.SERVERLOG_TELEMETRY_VARIABLES_FILE || path.join(process.env.SERVERCOM_DATA_DIR || "/var/lib/servercom", "telemetry-variables.json"),
    }),
    reader: createCompanionVariableReader(),
    stateStore: createTelemetryVariableStateStore({
      statePath: process.env.SERVERLOG_TELEMETRY_VARIABLE_STATE_FILE || path.join(process.env.SERVERCOM_DATA_DIR || "/var/lib/servercom", "telemetry-variable-state-v1.json"),
    }),
  });
  const realtimeVariablesProvider = createRealtimeVariablesProvider({
    metricsCollector: createCachedMetricsCollector({ collector: createMetricsCollector(), ttlMs: 2000 }),
    variableProvider: telemetryVariablesProvider,
  });
  const app = createApp(baseDir, {
    config,
    configPath,
    projectPath: runtimePaths.projectPath,
    assetsDir: runtimePaths.assetsDir,
    validateProject,
    loadProject,
    onProjectReloaded: () => {
      satelliteClient?.refreshDevice();
      clientHub?.broadcast({ type: "project-reloaded" });
    },
    authLoginClient: createSecurityLoginClient(),
    authMiddleware: createSecurityAuthMiddleware({
      validateToken: validationToken,
      loginPath: "/login",
    }),
    toolProxy,
    rebootClient,
    rebootGuard,
    restartScheduler,
    realtimeVariablesProvider,
  });
  const server = http.createServer(app);

  // Résolution d'une éventuelle intention restée en attente (preuve bootId).
  // Aucun déclenchement n'a lieu ici.
  void restartScheduler.initialize().catch((error) => {
    console.error("[RESTART] Résolution de preuve impossible:", error?.code || error?.message);
  });
  if (restartActivationAuthorized) restartScheduler.start();

  satelliteClient = createSatelliteClient({
    satelliteUrl: config.satelliteUrl,
    deviceId: config.deviceId,
    debug: config.debug,
    state,
    getSurfaceConfig,
    getAllPages,
    onKeyState: (keyState) => clientHub?.broadcastState(keyState),
    onStatus: (satelliteStatus) => {
      clientHub?.broadcast({ type: "sat-status", ...satelliteStatus });
    },
    onLog: (message) => {
      clientHub?.broadcast({ type: "log", message });
    },
    onSyncNavigate: ({ pageId, color, viaKey }) => {
      clientHub?.broadcast({ type: "sync-navigate", pageId, color, viaKey });
    },
  });

  clientHub = createClientHub({
    server,
    path: "/ws",
    debug: config.debug,
    deviceId: config.deviceId,
    state,
    onPress: (key) => satelliteClient.sendKeyPressTrue(key),
    onRelease: (key) => satelliteClient.sendKeyPressFalse(key),
    validateToken: validationToken,
    allowLoopbackWithoutToken: true,
  });
  const detachServerLogProxy = attachToolWebSocketProxy(server, {
    path: "/server-log/ws",
    target: { host: "127.0.0.1", port: 3110, path: "/" },
  });

  app.get("/status", (req, res) => {
    res.json({
      httpPort: config.httpPort,
      satelliteUrl: config.satelliteUrl,
      satellite: state.satelliteStatus,
      clients: clientHub.getClientCount(),
    });
  });

  async function shutdown(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[SERVER] Arrêt coordonné (code ${exitCode})`);
    restartScheduler.stop();
    satelliteClient?.stop();
    const shutdownResults = await Promise.allSettled([
      toolsController?.stop(),
      clientHub?.close(),
      Promise.resolve(detachServerLogProxy()),
      server.listening
        ? new Promise((resolve) => server.close(resolve))
        : Promise.resolve(),
    ]);
    const shutdownFailures = shutdownResults.filter((result) => result.status === "rejected");
    if (shutdownFailures.length > 0) {
      for (const failure of shutdownFailures) {
        console.error("[SERVER] Échec d’arrêt coordonné:", failure.reason);
      }
      process.exitCode = 1;
      process.exit(1);
      return;
    }
    process.exitCode = exitCode;
  }

  process.once("SIGTERM", () => void shutdown(0));
  process.once("SIGINT", () => void shutdown(0));

  toolsController = startTools(baseDir, config, {
    surfacePlusConfigPath: runtimePaths.surfacePlusConfigPath,
    onUnexpectedExit: (label, code) => {
      console.error(`[SERVER] Tool critique arrêté: ${label} (${code})`);
      void shutdown(1);
    },
  });

  satelliteClient.connect();
  server.listen(config.httpPort, () => {
    console.log(`[SERVER] HTTP + WS sur http://localhost:${config.httpPort}`);
  });
}

main();
