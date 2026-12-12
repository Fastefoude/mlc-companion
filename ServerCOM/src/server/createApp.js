const path = require("path");
const fs = require("fs");
const express = require("express");
const { exec } = require("child_process");
const { registerEditorAndAssetsRoutes } = require("./routesEditorAssets");
const { createRebootClient } = require("./reboot-client");
const { createSecurityLoginClient } = require("./security-login-client");
const { createKioskAccessMiddleware } = require("./kiosk-access");
const { registerRebootRoute } = require("./reboot-route");
const { registerRebootPushRoute } = require("./reboot-push-route");
const { registerConfigProjectionRoute } = require("./config-projection-route");
const { registerRealtimeVariablesRoute } = require("./realtime-variables-route");
const { createMlcAgentConfigProjectionClient } = require("../../tools/mlc-agent-manager/privileged-client");
const { createRebootGuard } = require("../restart/reboot-guard");
const { createSystemMetricsCollector } = require("../lib/system-metrics");
const { writeJsonAtomicSync } = require("../lib/atomic-write");

// Collector partagé pour /system-health
const systemMetricsCollector = createSystemMetricsCollector();

function createApp(baseDir, deps) {
  const authLoginClient = deps.authLoginClient || createSecurityLoginClient();
  const app = express();
  // Les images de l'Éditeur sont envoyées en Base64 : 8 Mio décodés
  // représentent environ 10,7 Mio dans le corps JSON.
  app.use(express.json({ limit: "12mb" }));

  app.get("/login", (_req, res) => {
    res.sendFile(path.join(baseDir, "tools", "manager", "login.html"));
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const result = await authLoginClient({
        username: req.body?.username,
        password: req.body?.password,
      }, { clientIp: req.ip || req.socket?.remoteAddress });
      if (result.cookies?.length) res.setHeader("Set-Cookie", result.cookies);
      return res.status(result.status).json(result.body);
    } catch (_error) {
      return res.status(503).json({ ok: false, error: { code: "AUTH_SERVICE_UNAVAILABLE" } });
    }
  });

  // Routes publiques - AVANT authMiddleware
  app.get("/api/ready", (_req, res) => {
    res.json({ ok: true, service: "servercom" });
  });

  app.get("/system-health", async (_req, res) => {
    try {
      const metrics = await systemMetricsCollector.collect();
      res.json(metrics);
    } catch (e) {
      res.status(503).json({
        ok: false,
        error: { code: "SYSTEM_HEALTH_UNAVAILABLE", message: String(e.message || e) },
      });
    }
  });

  // Route module API - expose keyStateKey depuis project.json (loopback uniquement)
  app.get("/api/module/v1/project", (req, res) => {
    // Autorisation loopback uniquement
    const remoteAddr = req.socket?.remoteAddress || "";
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remoteAddr)) {
      return res.status(401).json({
        ok: false,
        error: { code: "MODULE_API_AUTH_REQUIRED", message: "Accès loopback requis" },
      });
    }
    // Lire project.json depuis l’état persistant lorsqu’il est configuré.
    const projectPath = deps.projectPath || path.join(baseDir, "project.json");
    try {
      const raw = fs.readFileSync(projectPath, "utf8");
      const project = JSON.parse(raw);
      return res.json({
        version: 1,
        keyStateKey: project.keyStateKey ?? 0,
      });
    } catch (e) {
      return res.status(503).json({
        ok: false,
        error: { code: "PROJECT_UNAVAILABLE", message: "Projet non chargé" },
      });
    }
  });

  // Reboot distant : route push publique mais protégée par le jeton
  // ServerCOM↔Centrale. Elle doit précéder l'authentification opérateur (c'est
  // Centrale qui l'appelle, pas un navigateur). La garde mutuelle est la même
  // que celle du bouton local : une seule demande en vol.
  const rebootClient = deps.rebootClient || createRebootClient();
  const rebootGuard = deps.rebootGuard || createRebootGuard({
    requestReboot: () => rebootClient.requestReboot(),
  });
  const rebootPrivilegedClient = deps.rebootPrivilegedClient || createMlcAgentConfigProjectionClient();
  const verifyRebootToken = typeof deps.verifyRebootToken === "function"
    ? deps.verifyRebootToken
    : (token) => rebootPrivilegedClient.verifyRebootToken(token);
  registerRebootPushRoute(app, { verifyToken: verifyRebootToken, rebootTarget: rebootGuard });
  // Lecture distante de la projection d'agent : même jeton ServerCOM↔Centrale,
  // aucune surface sur un port auxiliaire et aucune donnée secrète.
  registerConfigProjectionRoute(app, { verifyToken: verifyRebootToken, projectionClient: rebootPrivilegedClient });
  registerRealtimeVariablesRoute(app, {
    verifyToken: typeof deps.verifyRealtimeVariablesToken === "function"
      ? deps.verifyRealtimeVariablesToken
      : (token) => rebootPrivilegedClient.verifyRealtimeVariablesToken(token),
    provider: deps.realtimeVariablesProvider,
  });

  // Auth middleware - APRÈS les routes publiques
  if (deps.authMiddleware) app.use(createKioskAccessMiddleware(deps.authMiddleware));
  if (deps.toolProxy) app.use(deps.toolProxy);
  registerRebootRoute(app, rebootGuard);

  // Manager avant public
  app.use("/", express.static(path.join(baseDir, "tools", "manager")));
  app.use("/img", express.static(deps.assetsDir || path.join(baseDir, "public", "img")));
  app.use(express.static(path.join(baseDir, "public")));

  // editor + assets + save project
  registerEditorAndAssetsRoutes(app, baseDir, deps);

  // services status (config manager)
  app.get("/manager/config", (req, res) => {
    const payload = {
      ok: true,
      surfacePlusAutostart: deps.config?.surfacePlusAutostart !== false,
    };
    if (deps.restartScheduler) {
      payload.restartSchedule = deps.restartScheduler.getStatus().schedule;
    }
    res.json(payload);
  });

  app.post("/manager/config", (req, res) => {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, "restartSchedule")) {
      if (!deps.restartScheduler) {
        res.status(503).json({ ok: false, error: { code: "REBOOT_SCHEDULE_UNAVAILABLE", message: "Planification indisponible" } });
        return;
      }
      try {
        const saved = deps.restartScheduler.setSchedule(req.body.restartSchedule);
        res.json({
          ok: true,
          restartSchedule: saved.schedule,
          note: "Planification durable enregistrée. Elle reste inerte tant que l'activation n'est pas autorisée séparément.",
        });
      } catch (error) {
        res.status(400).json({
          ok: false,
          error: { code: error?.code || "REBOOT_SCHEDULE_INVALID", message: error?.message || "Planification invalide" },
        });
      }
      return;
    }
    try {
      if (typeof req.body?.surfacePlusAutostart !== "boolean") {
        res.status(400).json({
          ok: false,
          error: "surfacePlusAutostart boolean requis",
        });
        return;
      }

      const configPath = deps.configPath || path.join(baseDir, "config.json");
      const current = JSON.parse(fs.readFileSync(configPath, "utf8"));
      current.surfacePlusAutostart = req.body.surfacePlusAutostart;
      writeJsonAtomicSync(configPath, current);

      if (deps.config) {
        deps.config.surfacePlusAutostart = current.surfacePlusAutostart;
      }

      res.json({
        ok: true,
        surfacePlusAutostart: current.surfacePlusAutostart,
        note: "Applique au prochain demarrage de ServerCOM.",
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.post("/manager/restart-servercom", (req, res) => {
    res.json({
      ok: true,
      note: "Redemarrage ServerCOM demande.",
    });

    setTimeout(() => {
      exec("systemctl restart serverCOM.service", (err) => {
        if (err) {
          console.error("[MANAGER] restart serverCOM failed:", err.message);
        }
      });
    }, 300);
  });

  return app;
}

module.exports = { createApp };