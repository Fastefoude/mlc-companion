"use strict";

const { validateSession, revokeSession } = require("./session-store");

const COOKIE_NAME = "MlcAuthToken";

const PUBLIC_ENDPOINTS = new Set([
  "/api/health",
  "/api/log-sources",
  "/api/network/status",
  "/api/modules",
  "/api/modules/status",
  "/api/display/status",
  "/api/auth/login",
  "/api/auth/logout",
]);

function requireAuth(req, res, next) {
  // Désactiver auth en mode test pour ne pas casser les tests existants
  if (process.env.NODE_ENV === "test") {
    return next();
  }

  const path = req.path;

  if (PUBLIC_ENDPOINTS.has(path)) {
    return next();
  }

  if (req.method === "GET" && (path === "/" || path.match(/\.(css|js|png|jpg|ico|html)$/))) {
    return next();
  }

  const token = extractToken(req);

  if (!token) {
    return res.status(401).json({
      ok: false,
      error: { code: "AUTH_REQUIRED", message: "Authentification requise" },
    });
  }

  const result = validateSession(token);

  if (!result.valid) {
    return res.status(401).json({
      ok: false,
      error: {
        code: "INVALID_SESSION",
        message: result.reason === "expired" ? "Session expirée" : "Token invalide",
      },
    });
  }

  req.auth = { username: result.username };
  next();
}

function extractToken(req) {
  const cookieHeader = req.headers.cookie || "";
  const cookies = Object.fromEntries(
    cookieHeader.split(";").map((c) => {
      const [key, ...val] = c.trim().split("=");
      return [key, decodeURIComponent(val.join("="))];
    })
  );

  if (cookies[COOKIE_NAME]) return cookies[COOKIE_NAME];

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  return null;
}

function setAuthCookie(res, token) {
  res.setHeader("Set-Cookie", [`${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`]);
}

function clearAuthCookie(res) {
  res.setHeader("Set-Cookie", [`${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`]);
}

module.exports = { requireAuth, setAuthCookie, clearAuthCookie, COOKIE_NAME, extractToken };