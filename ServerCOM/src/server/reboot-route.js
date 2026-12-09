"use strict";

const { createRebootGuard } = require("../restart/reboot-guard");

function registerRebootRoute(app, rebootTarget) {
  // La route et le déclencheur planifié partagent la même garde : une seule
  // demande peut être en vol, quelle que soit son origine. Aucune donnée
  // utilisateur n'atteint le helper.
  const guard = rebootTarget && typeof rebootTarget.run === "function"
    ? rebootTarget
    : createRebootGuard({ requestReboot: () => rebootTarget.requestReboot() });

  app.post("/manager/reboot-pi", async (req, res) => {
    if (req.body?.confirmed !== true) {
      res.status(400).json({ ok: false, error: { code: "REBOOT_CONFIRMATION_REQUIRED", message: "Confirmation explicite requise" } });
      return;
    }
    try {
      const result = await guard.run();
      if (result.ok !== true || result.accepted !== true) throw Object.assign(new Error("Demande de reboot refusée"), { code: "REBOOT_REQUEST_FAILED" });
      res.status(202).json({ ok: true, reboot: { accepted: true, requestedAt: new Date().toISOString(), expectedDisconnect: true }, message: "Redémarrage du Raspberry Pi accepté. La connexion va être interrompue." });
    } catch (error) {
      const code = error?.code || "REBOOT_REQUEST_FAILED";
      const status = code === "REBOOT_MUTATION_IN_PROGRESS" ? 409
        : code === "REBOOT_HELPER_UNAVAILABLE" ? 503
          : code === "REBOOT_HELPER_RESPONSE_INVALID" ? 502
            : 500;
      res.status(status).json({ ok: false, error: { code, message: error?.message || "Demande de reboot impossible" } });
    }
  });
}

module.exports = { registerRebootRoute };
