"use strict";

// Adresse source locale de la route vers un hôte distant, côté helper privilégié.
// Règle : l'URL reboot remontée à la Centrale doit porter l'IP de l'interface
// par laquelle le Pi joint la Centrale (eth1), jamais la première interface
// trouvée (eth0). Aucun socket n'est ouvert ici : la table de routage du noyau
// (/proc/net/route) et os.networkInterfaces() suffisent, ce qui garde le helper
// synchrone. Toute impossibilité est un refus explicite.

const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const ROUTE_TABLE_PATH = "/proc/net/route";
const LABEL = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_LITERAL = new RegExp(`^${LABEL}(?:\\.${LABEL}){3}$`);
const REBOOT_URL_PATTERN = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;
const RTF_UP = 0x1;

function unavailable() {
  const error = new Error("MLC_SOURCE_ADDRESS_UNAVAILABLE");
  error.code = "MLC_SOURCE_ADDRESS_UNAVAILABLE";
  return error;
}

function isIpv4Literal(value) {
  return typeof value === "string" && IPV4_LITERAL.test(value);
}

function ipv4ToInt(value) {
  if (!isIpv4Literal(value)) throw unavailable();
  return value.split(".").reduce((acc, part) => ((acc << 8) | Number(part)) >>> 0, 0) >>> 0;
}

// /proc/net/route imprime les adresses en hexadécimal, octets inversés.
function hexToIpv4(hex) {
  if (typeof hex !== "string" || !/^[0-9A-Fa-f]{1,8}$/.test(hex)) throw unavailable();
  const raw = Number.parseInt(hex, 16) >>> 0;
  const swapped = (((raw & 0xff) << 24) | (((raw >>> 8) & 0xff) << 16)
    | (((raw >>> 16) & 0xff) << 8) | ((raw >>> 24) & 0xff)) >>> 0;
  return swapped;
}

function bitCount(value) {
  let count = 0;
  let current = value >>> 0;
  while (current !== 0) {
    count += current & 1;
    current >>>= 1;
  }
  return count;
}

function parseRouteTable(text) {
  if (typeof text !== "string") throw unavailable();
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const routes = [];
  for (const line of lines.slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 8) continue;
    const [iface, destinationHex, , flagsHex, , , metricRaw, maskHex] = columns;
    routes.push(Object.freeze({
      iface,
      destination: hexToIpv4(destinationHex),
      mask: hexToIpv4(maskHex),
      flags: Number.parseInt(flagsHex, 16) || 0,
      metric: Number.parseInt(metricRaw, 10) || 0,
    }));
  }
  return Object.freeze(routes);
}

function bestRoute(routes, target) {
  let best = null;
  for (const route of routes) {
    if ((route.flags & RTF_UP) === 0) continue;
    if (((target & route.mask) >>> 0) !== ((route.destination & route.mask) >>> 0)) continue;
    if (best === null
      || bitCount(route.mask) > bitCount(best.mask)
      || (bitCount(route.mask) === bitCount(best.mask) && route.metric < best.metric)) {
      best = route;
    }
  }
  return best;
}

function interfaceIpv4(iface, interfaces) {
  const entries = interfaces?.[iface];
  if (!Array.isArray(entries)) return null;
  for (const entry of entries) {
    if (entry && (entry.family === "IPv4" || entry.family === 4)
      && typeof entry.address === "string" && isIpv4Literal(entry.address)) {
      return entry.address;
    }
  }
  return null;
}

/**
 * Résolution de nom synchrone (le helper CJS ne peut pas attendre un
 * `dns.lookup`). `getent ahosts` est présent sur Debian ; en cas d'absence ou
 * d'échec, refus explicite (l'appelant retombe alors sur l'URL fournie).
 */
function resolveHostnameViaGetent(host) {
  try {
    const output = execFileSync("/usr/bin/getent", ["ahosts", host], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of output.split(/\r?\n/)) {
      const candidate = line.trim().split(/\s+/)[0];
      if (isIpv4Literal(candidate)) return candidate;
    }
  } catch {
    // Traité comme un refus ci-dessous.
  }
  throw unavailable();
}

function determineSourceAddress({
  destination,
  readRouteTable = () => fs.readFileSync(ROUTE_TABLE_PATH, "utf8"),
  interfaces = os.networkInterfaces(),
  resolveHost = resolveHostnameViaGetent,
} = {}) {
  if (typeof destination !== "string" || destination.length === 0 || destination.length > 253) throw unavailable();
  const address = isIpv4Literal(destination) ? destination : resolveHost(destination);
  const target = ipv4ToInt(address);
  let table;
  try {
    table = parseRouteTable(readRouteTable());
  } catch {
    throw unavailable();
  }
  const route = bestRoute(table, target);
  if (!route) throw unavailable();
  const local = interfaceIpv4(route.iface, interfaces);
  if (!local) throw unavailable();
  return local;
}

/**
 * Compose l'origine reboot `http://<ip source>:<port>` à partir de l'URL fournie
 * à l'installation (qui porte le port ServerCOM). Si l'IP source n'est pas
 * déterminable, l'URL fournie sert de repli — jamais d'IP inventée ; si aucune
 * URL n'est fournie, le helper n'ajoute aucun canal reboot.
 */
function composeRebootBaseUrl({ rebootUrl, centralHost, determineSource = determineSourceAddress } = {}) {
  const match = typeof rebootUrl === "string" ? REBOOT_URL_PATTERN.exec(rebootUrl) : null;
  if (!match) throw unavailable();
  const port = Number(match[5]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw unavailable();
  let source;
  try {
    source = determineSource({ destination: centralHost });
  } catch {
    return rebootUrl;
  }
  if (!isIpv4Literal(source) || source === "0.0.0.0") return rebootUrl;
  return `http://${source}:${port}`;
}

module.exports = {
  ROUTE_TABLE_PATH,
  composeRebootBaseUrl,
  determineSourceAddress,
  isIpv4Literal,
  parseRouteTable,
};
