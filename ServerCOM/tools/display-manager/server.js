"use strict";

const { createApp } = require("./app");
const { createDisplayClient } = require("./lib/privileged-client");
const { createSecurityAuthMiddleware } = require("../auth/lib/security-auth");

const PORT = Number(process.env.DISPLAY_MANAGER_PORT || 3140);
const HOST = process.env.DISPLAY_MANAGER_HOST || "127.0.0.1";
const KIOSK_HOME_DIR = process.env.DISPLAY_MANAGER_KIOSK_HOME;

if (!KIOSK_HOME_DIR) {
  throw new Error("DISPLAY_MANAGER_KIOSK_HOME requis");
}

const displayClient = createDisplayClient();
const app = createApp({
  statusProvider: () => displayClient.getStatus(),
  rotationProvider: ({ rotation }) => displayClient.setRotation(rotation),
  sleepProvider: (payload) => displayClient.setSleep(payload),
  authMiddleware: createSecurityAuthMiddleware(),
});

app.listen(PORT, HOST, () => {
  console.log(`[display-manager] listening on http://${HOST}:${PORT}`);
});
