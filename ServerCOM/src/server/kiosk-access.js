"use strict";

const KIOSK_PUBLIC_PATHS = new Set([
  "/kiosk.html",
  "/companionGraphics.js",
  "/project.json",
  "/img/",
]);

function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function isKioskAssetRequest(req) {
  return (req.method === "GET" || req.method === "HEAD")
    && (KIOSK_PUBLIC_PATHS.has(req.path) || req.path.startsWith("/fonts/") || req.path.startsWith("/img/"));
}

function createKioskAccessMiddleware(authMiddleware) {
  if (typeof authMiddleware !== "function") throw new TypeError("authMiddleware requis");

  return function kioskAccessMiddleware(req, res, next) {
    if (isKioskAssetRequest(req) && isLoopbackAddress(req.socket?.remoteAddress)) {
      return next();
    }
    return authMiddleware(req, res, next);
  };
}

module.exports = {
  createKioskAccessMiddleware,
  isKioskAssetRequest,
  isLoopbackAddress,
};
