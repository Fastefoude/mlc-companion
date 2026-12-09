"use strict";

const { createApp } = require("./app");
const { createPrivilegedClient } = require("./lib/privileged-client");
const { createSecurityAuthMiddleware } = require("../auth/lib/security-auth");

const port = Number.parseInt(process.env.MODULE_MANAGER_PORT || "3130", 10);
const host = process.env.MODULE_MANAGER_HOST || "127.0.0.1";
const privilegedClient = createPrivilegedClient();
const app = createApp({
  listProvider: () => privilegedClient.listModules(),
  importProvider: (token) => privilegedClient.importModule(token),
  exportProvider: (moduleId) => privilegedClient.exportModule(moduleId),
  quarantineProvider: (moduleId) => privilegedClient.quarantineModule(moduleId),
  authMiddleware: createSecurityAuthMiddleware(),
});

app.listen(port, host, () => {
  console.log(`[companion-module-manager] listening on http://${host}:${port}`);
});
