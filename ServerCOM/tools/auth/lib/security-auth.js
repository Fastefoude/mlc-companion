"use strict";

const { extractToken, clearAuthCookie } = require("./middleware");

const DEFAULT_VALIDATION_URL = "http://127.0.0.1:3150/api/auth/validate";

function createSecuritySessionValidator({
  fetchFn = globalThis.fetch,
  validationUrl = process.env.MLC_SECURITY_AUTH_VALIDATE_URL || DEFAULT_VALIDATION_URL,
} = {}) {
  if (typeof fetchFn !== "function") throw new TypeError("fetchFn requis");

  return async function validateToken(token) {
    try {
      const response = await fetchFn(validationUrl, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000),
      });
      if (response.status === 401) return { valid: false };
      if (!response.ok) return { valid: false, unavailable: true };
      const body = await response.json();
      return body?.ok && typeof body.username === "string"
        ? { valid: true, username: body.username }
        : { valid: false };
    } catch (_error) {
      return { valid: false, unavailable: true };
    }
  };
}

function createSecurityAuthMiddleware({
  validateToken = createSecuritySessionValidator(),
  loginPath = null,
} = {}) {
  if (typeof validateToken !== "function") throw new TypeError("validateToken requis");

  return async function requireSecurityAuth(req, res, next) {
    const token = extractToken(req);
    if (!token) {
      const acceptsHtml = req.headers.accept?.includes("text/html");
      if (loginPath && req.method === "GET" && acceptsHtml) {
        const returnTo = req.originalUrl || req.url || "/";
        return res.redirect(302, `${loginPath}?returnTo=${encodeURIComponent(returnTo)}`);
      }
      return res.status(401).json({
        ok: false,
        error: { code: "AUTH_REQUIRED", message: "Authentification requise" },
      });
    }

    const result = await validateToken(token);
    if (!result.valid) {
      const acceptsHtml = req.headers.accept?.includes("text/html");
      if (!result.unavailable && loginPath && req.method === "GET" && acceptsHtml) {
        clearAuthCookie(res);
        const returnTo = req.originalUrl || req.url || "/";
        return res.redirect(302, `${loginPath}?returnTo=${encodeURIComponent(returnTo)}`);
      }
      return res.status(result.unavailable ? 503 : 401).json({
        ok: false,
        error: {
          code: result.unavailable ? "AUTH_SERVICE_UNAVAILABLE" : "INVALID_SESSION",
          message: result.unavailable ? "Service d'authentification indisponible" : "Session invalide",
        },
      });
    }

    req.auth = { username: result.username };
    return next();
  };
}

module.exports = {
  DEFAULT_VALIDATION_URL,
  createSecuritySessionValidator,
  createSecurityAuthMiddleware,
};
