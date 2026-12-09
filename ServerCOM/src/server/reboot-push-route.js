"use strict";

/**
 * Route reboot distant « push » exposée par ServerCOM.
 *
 * Centrale pousse `POST /api/reboot` avec `Authorization: Bearer <jeton>` ; le
 * jeton est le secret ServerCOM↔Centrale créé à l'installation de
 * l'invitation d'enrôlement (fichier 0600 root:servercom, jamais journalisé).
 * Un jeton absent, mal formé ou faux donne 401 sans jamais toucher au helper
 * de reboot. Un jeton valide déclenche la garde de reboot existante
 * (`mlc-rebootctl` via sudoers) et répond 202 avec l'acceptation.
 */

const REBOOT_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function bearerToken(header) {
  if (typeof header !== "string") return null;
  const match = /^Bearer ([A-Za-z0-9._~+/-]+={0,2})$/.exec(header);
  if (!match) return null;
  return REBOOT_TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}

function registerRebootPushRoute(app, { verifyToken, rebootTarget } = {}) {
  app.post("/api/reboot", async (req, res) => {
    const token = bearerToken(req.headers?.authorization);
    if (!token) {
      res.status(401).json({ ok: false, accepted: false, error: { code: "REBOOT_TOKEN_REQUIRED" } });
      return;
    }
    if (typeof verifyToken !== "function") {
      res.status(503).json({ ok: false, accepted: false, error: { code: "REBOOT_TOKEN_UNAVAILABLE" } });
      return;
    }
    let valid;
    try {
      valid = await verifyToken(token);
    } catch (error) {
      const code = error?.code === "MLC_REBOOT_TOKEN_UNAVAILABLE" ? "REBOOT_TOKEN_UNAVAILABLE" : "REBOOT_TOKEN_UNAVAILABLE";
      res.status(503).json({ ok: false, accepted: false, error: { code } });
      return;
    }
    if (valid !== true) {
      res.status(401).json({ ok: false, accepted: false, error: { code: "REBOOT_TOKEN_INVALID" } });
      return;
    }
    if (!rebootTarget || typeof rebootTarget.run !== "function") {
      res.status(503).json({ ok: false, accepted: false, error: { code: "REBOOT_HELPER_UNAVAILABLE" } });
      return;
    }
    try {
      const result = await rebootTarget.run();
      if (result?.ok !== true || result?.accepted !== true) {
        res.status(500).json({ ok: false, accepted: false, error: { code: "REBOOT_REQUEST_FAILED" } });
        return;
      }
      res.status(202).json({ ok: true, accepted: true, reboot: { accepted: true, requestedAt: new Date().toISOString() } });
    } catch (error) {
      const code = error?.code || "REBOOT_REQUEST_FAILED";
      const status = code === "REBOOT_MUTATION_IN_PROGRESS" ? 409
        : code === "REBOOT_HELPER_UNAVAILABLE" ? 503
          : code === "REBOOT_HELPER_RESPONSE_INVALID" ? 502
            : 500;
      res.status(status).json({ ok: false, accepted: false, error: { code } });
    }
  });
}

module.exports = { bearerToken, registerRebootPushRoute };
