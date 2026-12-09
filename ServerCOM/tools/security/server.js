"use strict";

const path = require("node:path");
const net = require("node:net");
const express = require("express");
const { requireAuth, setAuthCookie, clearAuthCookie, COOKIE_NAME, extractToken } = require("../auth/lib/middleware");
const { createSession, revokeSession, revokeAllSessions, validateSession } = require("../auth/lib/session-store");
const { verifyPassword, setStoredHash, verifyLogin, setStoredLogin, hashPassword } = require("../auth/lib/password-store");
const { createFirewallClient } = require("./lib/firewall-client");
const { createNetworkInterfaceProvider } = require("./lib/network-interface-provider");
const { createLoginAttemptGuard } = require("./lib/login-attempt-guard");

const PORT = Number(process.env.SECURITY_PORT || 3150);
const HOST = process.env.SECURITY_HOST || "127.0.0.1";

function parseRules(output) {
  return String(output || "")
    .split("\n")
    .map((line) => {
      const match = line.match(/^\[\s*(\d+)\]\s+(.+)$/);
      if (!match) return null;
      const raw = match[2];
      const interfaceMatch = raw.match(/\bon\s+([A-Za-z0-9_.:-]+)\s*$/);
      return {
        id: match[1],
        interface: interfaceMatch ? interfaceMatch[1] : null,
        raw,
        action: raw.includes("DENY") ? "deny" : "allow",
      };
    })
    .filter(Boolean);
}

function parseFirewallStatus(output) {
  const match = String(output || "").match(/^Status:\s*(active|inactive)\s*$/mi);
  return match ? match[1].toLowerCase() : "unknown";
}

function firewallFailure(res, error) {
  return res.status(500).json({
    ok: false,
    error: { code: error.code || "FIREWALL_FAILED", message: error.message },
  });
}

function normalizeIp(value) {
  const address = String(value || "").trim();
  return address.startsWith("::ffff:") ? address.slice(7) : address;
}

function resolveLoginClientKey(req) {
  const directAddress = normalizeIp(req.socket?.remoteAddress || req.ip || "unknown");
  const isLoopback = directAddress === "127.0.0.1" || directAddress === "::1";
  const forwarded = normalizeIp(req.headers?.["x-mlc-client-ip"]);
  if (isLoopback && net.isIP(forwarded)) return forwarded;
  return normalizeIp(req.ip || directAddress || "unknown");
}

function createSecurityApp(dependencies = {}) {
  const firewallClient = dependencies.firewallClient || createFirewallClient();
  const networkInterfaceProvider = dependencies.networkInterfaceProvider || createNetworkInterfaceProvider();
  const loginAttemptGuard = dependencies.loginAttemptGuard || createLoginAttemptGuard();
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "public")));

  app.post("/api/auth/login", (req, res) => {
    const clientKey = resolveLoginClientKey(req);
    const attempt = loginAttemptGuard.check(clientKey);
    if (!attempt.allowed) {
      res.setHeader("Retry-After", String(attempt.retryAfterSeconds));
      return res.status(429).json({ ok: false, error: { code: "LOGIN_RATE_LIMITED", message: "Trop de tentatives" } });
    }
    const { username, password } = req.body || {};
    if (!username || !password) {
      loginAttemptGuard.recordFailure(clientKey);
      return res.status(400).json({ ok: false, error: { code: "MISSING_CREDENTIALS", message: "Username et password requis" } });
    }
    if (!verifyLogin(username) || !verifyPassword(password)) {
      loginAttemptGuard.recordFailure(clientKey);
      return res.status(401).json({ ok: false, error: { code: "INVALID_CREDENTIALS", message: "Identifiants invalides" } });
    }
    loginAttemptGuard.recordSuccess(clientKey);
    const token = createSession(username);
    setAuthCookie(res, token);
    return res.json({ ok: true, username });
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = req.headers.cookie?.split(";").find((cookie) => cookie.trim().startsWith(`${COOKIE_NAME}=`))?.split("=")[1];
    if (token) revokeSession(token);
    clearAuthCookie(res);
    return res.json({ ok: true });
  });

  app.get("/api/auth/validate", (req, res) => {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED", message: "Authentification requise" } });
    }
    const result = validateSession(token);
    if (!result.valid) {
      return res.status(401).json({ ok: false, error: { code: "INVALID_SESSION", message: "Session invalide" } });
    }
    return res.json({ ok: true, username: result.username });
  });

  app.post("/api/auth/change-password", requireAuth, (req, res) => {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    if (!newPassword || newPassword.length < 12) {
      return res.status(400).json({ ok: false, error: { code: "PASSWORD_TOO_SHORT", message: "Mot de passe minimum 12 caractères" } });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ ok: false, error: { code: "PASSWORD_MISMATCH", message: "Les passwords ne correspondent pas" } });
    }
    if (!verifyPassword(currentPassword)) {
      return res.status(401).json({ ok: false, error: { code: "INVALID_CURRENT_PASSWORD", message: "Password actuel incorrect" } });
    }
    setStoredHash(hashPassword(newPassword));
    revokeAllSessions();
    clearAuthCookie(res);
    return res.json({ ok: true, message: "Password changé. Reconnexion requise." });
  });

  app.post("/api/auth/change-login", requireAuth, (req, res) => {
    const { newLogin, currentPassword } = req.body || {};
    if (!newLogin) {
      return res.status(400).json({ ok: false, error: { code: "MISSING_LOGIN", message: "Nouvel identifiant requis" } });
    }
    if (!verifyPassword(currentPassword)) {
      return res.status(401).json({ ok: false, error: { code: "INVALID_CURRENT_PASSWORD", message: "Password actuel incorrect" } });
    }
    setStoredLogin(newLogin);
    revokeAllSessions();
    clearAuthCookie(res);
    return res.json({ ok: true, message: "Identifiant changé. Reconnexion requise." });
  });

  app.get("/api/firewall/interfaces", requireAuth, async (_req, res) => {
    try {
      return res.json({ ok: true, interfaces: await networkInterfaceProvider() });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.get("/api/firewall/status", requireAuth, async (_req, res) => {
    try {
      const result = await firewallClient.getStatus();
      return res.json({ ok: true, status: parseFirewallStatus(result.output), output: result.output || "" });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.get("/api/firewall/rules", requireAuth, async (_req, res) => {
    try {
      const result = await firewallClient.getRules();
      return res.json({ ok: true, rules: parseRules(result.output), output: result.output || "" });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.post("/api/firewall/base-policy", requireAuth, async (_req, res) => {
    try {
      const result = await firewallClient.setBasePolicy();
      return res.json({ ok: true, output: result.output || "" });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.post("/api/firewall/interface-control", requireAuth, async (req, res) => {
    try {
      const result = await firewallClient.setInterfaceControl(req.body?.interfaceName, req.body?.action);
      return res.json({ ok: true, output: result.output || "" });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.post("/api/firewall/rule", requireAuth, async (req, res) => {
    try {
      await firewallClient.addRule(req.body || {});
      return res.json({ ok: true, message: "Règle ajoutée" });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.delete("/api/firewall/rule/:id", requireAuth, async (req, res) => {
    try {
      await firewallClient.deleteRule(req.params.id);
      return res.json({ ok: true, message: "Règle supprimée" });
    } catch (error) {
      return firewallFailure(res, error);
    }
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true, service: "security", port: PORT }));
  return app;
}

if (require.main === module) {
  createSecurityApp().listen(PORT, HOST, () => console.log(`[security] listen on ${HOST}:${PORT}`));
}

module.exports = { createSecurityApp, parseRules, resolveLoginClientKey };
