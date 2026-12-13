"use strict";

const os = require("node:os");

/**
 * Construit l'origine de repli du canal reboot au moment où l'invitation est
 * déposée. L'adresse réseau peut changer après le démarrage du manager ; elle
 * ne doit donc pas être capturée au chargement du processus.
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

function createRebootBootstrapInstaller({ client, httpPort, interfaces = os.networkInterfaces } = {}) {
  if (!client || typeof client.installBootstrap !== "function" || typeof interfaces !== "function") {
    throw new TypeError("client et interfaces requis");
  }
  return Object.freeze({
    installBootstrap(input = {}) {
      const rebootUrl = resolveRebootBaseUrl({ httpPort, interfaces: interfaces() });
      return Promise.resolve(client.installBootstrap({ ...input, rebootUrl }))
        .then((result) => ({ ...result, rebootChannelRequested: rebootUrl !== null }));
    },
  });
}

module.exports = { createRebootBootstrapInstaller, resolveRebootBaseUrl };
