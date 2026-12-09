"use strict";

const { createApp } = require("./app");
const { createMutationLock } = require("./lib/mutation-lock");
const { createPrivilegedClient } = require("./lib/privileged-client");
const { createStatusProvider } = require("./lib/status-provider");
const { createSystemCollector } = require("./lib/system-collector");
const { createWifiActionProvider } = require("./lib/wifi-action-provider");
const { createWifiConfigProvider } = require("./lib/wifi-config-provider");
const { createWiredConfigProvider } = require("./lib/wired-config-provider");
const { createSecurityAuthMiddleware } = require("../auth/lib/security-auth");

const PORT = Number(process.env.NETCFG_PORT || 3101);
const HOST = process.env.NETCFG_HOST || "127.0.0.1";

const privilegedClient = createPrivilegedClient();
const collectSnapshot = createSystemCollector({
  readHostapdConfig: async () => {
    const result = await privilegedClient.run("wifi-status");
    if (typeof result.hostapd !== "string") {
      throw new Error("Réponse expurgée hostapd invalide");
    }
    return result.hostapd;
  },
});
const statusProvider = createStatusProvider({ collectSnapshot });
const mutationLock = createMutationLock();
const wifiActionProvider = createWifiActionProvider({
  privilegedClient,
  statusProvider,
  mutationLock,
});
const wifiConfigProvider = createWifiConfigProvider({
  privilegedClient,
  statusProvider,
  mutationLock,
});
const wiredConfigProvider = createWiredConfigProvider({
  privilegedClient,
  statusProvider,
  mutationLock,
});
const app = createApp({
  statusProvider,
  wifiActionProvider,
  wifiConfigProvider,
  wiredConfigProvider,
  authMiddleware: createSecurityAuthMiddleware(),
});

app.listen(PORT, HOST, () => {
  console.log(`[net-config-api] listening on http://${HOST}:${PORT}`);
});
