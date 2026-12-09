"use strict";

const DEFAULT_URL = "http://127.0.0.1:3101/api/network/status";
const IFNAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$/;

const ROLES = [
  { key: "controlLan", source: (status) => status.wired?.controlLan?.ifname, label: "LAN contrôle" },
  { key: "externalAccess", source: (status) => status.wired?.externalAccess?.ifname, label: "Accès extérieur" },
  { key: "wifiLocal", source: (status) => status.wifiLocal?.ifname, label: "Wi‑Fi local" },
];

function createNetworkInterfaceProvider({ fetchFn = globalThis.fetch, url = process.env.NETWORK_STATUS_URL || DEFAULT_URL } = {}) {
  if (typeof fetchFn !== "function") throw new TypeError("fetchFn requis");

  return async function provideInterfaces() {
    const response = await fetchFn(url, {
      headers: { "X-MLC-Internal-Caller": "security-interface-provider" },
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`Statut réseau indisponible (${response.status})`);
    const status = await response.json();
    const seen = new Set();
    return ROLES.map((role) => ({ role: role.key, ifname: role.source(status) }))
      .filter(({ ifname }) => typeof ifname === "string" && IFNAME.test(ifname) && !seen.has(ifname) && seen.add(ifname))
      .map(({ role, ifname }) => ({
        ifname,
        role,
        label: `${ROLES.find((entry) => entry.key === role).label} (${ifname})`,
      }));
  };
}

module.exports = { createNetworkInterfaceProvider };
