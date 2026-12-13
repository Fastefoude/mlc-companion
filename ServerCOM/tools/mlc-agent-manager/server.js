"use strict";

const { createMlcAgentManagerLoopbackApp } = require("./app");
const { createMlcAgentConfigProjectionClient } = require("./privileged-client");
const { createMlcAgentConfigurationAudit } = require("./audit");
const { createRebootBootstrapInstaller } = require("./reboot-provisioning");
const { createSecurityAuthMiddleware } = require("../auth/lib/security-auth");

const port = Number.parseInt(process.env.MLC_AGENT_MANAGER_PORT || "3160", 10);
const host = process.env.MLC_AGENT_MANAGER_HOST || "127.0.0.1";

const client = createMlcAgentConfigProjectionClient();
const rebootBootstrapInstaller = createRebootBootstrapInstaller({
  client,
  httpPort: process.env.SERVERCOM_REBOOT_PORT || 3000,
});

// L'installateur ajoute l'origine reboot calculée côté serveur au dépôt de
// l'invitation ; l'opérateur ne peut pas la modifier depuis le navigateur.
const bootstrapInstaller = {
  installBootstrap(input = {}) {
    return rebootBootstrapInstaller.installBootstrap(input);
  },
  restartAgent() {
    return client.restartAgent();
  },
};

const app = createMlcAgentManagerLoopbackApp({
  authMiddleware: createSecurityAuthMiddleware(),
  agentConfigStore: client,
  bootstrapInstaller,
  getActor: (request) => request.auth?.username,
  audit: createMlcAgentConfigurationAudit(),
});

app.listen(port, host, () => {
  console.log(`[mlc-agent-manager] listening on http://${host}:${port}`);
});
