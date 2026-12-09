"use strict";

const os = require("node:os");
const { createMlcAgentManagerLoopbackApp } = require("./app");
const { createMlcAgentConfigProjectionClient } = require("./privileged-client");
const { createMlcAgentConfigurationAudit } = require("./audit");
const { createSecurityAuthMiddleware } = require("../auth/lib/security-auth");

const port = Number.parseInt(process.env.MLC_AGENT_MANAGER_PORT || "3160", 10);
const host = process.env.MLC_AGENT_MANAGER_HOST || "127.0.0.1";

/**
 * Origine reboot de repli, remontée à Centrale via le bootstrap d'enrôlement.
 * Le helper privilégié recompose désormais l'hôte avec l'IP source de la route
 * vers la Centrale (Pi multi-interfaces) ; cette valeur n'est utilisée que si
 * cette détermination échoue. On ne publie qu'une IPv4 locale littérale : aucun
 * nom à résoudre côté Centrale, aucun chemin, aucun identifiant.
 */
function resolveRebootBaseUrl({ httpPort, interfaces = os.networkInterfaces() } = {}) {
  const listenPort = Number(httpPort);
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) return null;
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry && entry.family === "IPv4" && entry.internal === false
        && typeof entry.address === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(entry.address)) {
        return `http://${entry.address}:${listenPort}`;
      }
    }
  }
  return null;
}

const rebootBaseUrl = resolveRebootBaseUrl({ httpPort: process.env.SERVERCOM_REBOOT_PORT || 3000 });

const client = createMlcAgentConfigProjectionClient();

// L'installateur ajoute l'origine reboot calculée côté serveur : l'opérateur
// ne peut pas la modifier depuis le navigateur.
const bootstrapInstaller = {
  installBootstrap(input = {}) {
    return client.installBootstrap({ ...input, rebootUrl: rebootBaseUrl });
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
