"use strict";

// Adresse source de la route vers la Centrale, côté helper privilégié.
// Table de routage factice, aucune interface ni socket réel.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  composeRebootBaseUrl,
  determineSourceAddress,
  isIpv4Literal,
  parseRouteTable,
} = require("../tools/mlc-agent-manager/source-address");

const ROUTE_TABLE = [
  "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT",
  "eth0\t00000000\t0102000A\t0003\t0\t0\t100\t00000000\t0\t0\t0",
  "eth1\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0",
  "wlan0\t0000000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0",
].join("\n");

const INTERFACES = {
  lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  eth0: [{ family: "IPv4", address: "192.168.0.50", internal: false }],
  eth1: [{ family: "IPv4", address: "192.168.1.67", internal: false }],
  wlan0: [{ family: "IPv4", address: "10.0.0.1", internal: false }],
};

function withTable(table = ROUTE_TABLE, interfaces = INTERFACES) {
  return { readRouteTable: () => table, interfaces };
}

test("l IP source suit la route la plus spécifique vers la Centrale (eth1), pas la première interface", () => {
  const source = determineSourceAddress({ destination: "192.168.1.10", ...withTable() });
  assert.equal(source, "192.168.1.67");
});

test("une destination hors des réseaux locaux suit la route par défaut", () => {
  const source = determineSourceAddress({ destination: "203.0.113.9", ...withTable() });
  assert.equal(source, "192.168.0.50");
});

test("un nom d hôte est résolu puis routé de la même façon", () => {
  const calls = [];
  const source = determineSourceAddress({
    destination: "mlc-central.lan",
    ...withTable(),
    resolveHost: (host) => {
      calls.push(host);
      return "192.168.1.10";
    },
  });
  assert.equal(source, "192.168.1.67");
  assert.deepEqual(calls, ["mlc-central.lan"]);
});

test("aucune route applicable refuse explicitement, sans valeur par défaut", () => {
  assert.throws(
    () => determineSourceAddress({ destination: "192.168.1.10", ...withTable("Iface\tDestination\n") }),
    { code: "MLC_SOURCE_ADDRESS_UNAVAILABLE" },
  );
});

test("une interface de sortie sans IPv4 refuse explicitement", () => {
  assert.throws(
    () => determineSourceAddress({
      destination: "192.168.1.10",
      ...withTable(ROUTE_TABLE, { eth1: [{ family: "IPv6", address: "fe80::1" }] }),
    }),
    { code: "MLC_SOURCE_ADDRESS_UNAVAILABLE" },
  );
});

test("une destination invalide refuse sans lire la table", () => {
  let reads = 0;
  assert.throws(
    () => determineSourceAddress({
      destination: "",
      readRouteTable: () => { reads += 1; return ROUTE_TABLE; },
      interfaces: INTERFACES,
    }),
    { code: "MLC_SOURCE_ADDRESS_UNAVAILABLE" },
  );
  assert.equal(reads, 0);
});

test("parseRouteTable décode les adresses hexadécimales octet-inversées", () => {
  const routes = parseRouteTable(ROUTE_TABLE);
  assert.equal(routes.length, 3);
  assert.deepEqual(
    routes.map((route) => route.iface),
    ["eth0", "eth1", "wlan0"],
  );
});

test("composeRebootBaseUrl remplace l hôte par l IP source et garde le port ServerCOM", () => {
  const url = composeRebootBaseUrl({
    rebootUrl: "http://192.168.0.50:3000",
    centralHost: "192.168.1.10",
    determineSource: () => "192.168.1.67",
  });
  assert.equal(url, "http://192.168.1.67:3000");
});

test("composeRebootBaseUrl conserve le port non standard", () => {
  const url = composeRebootBaseUrl({
    rebootUrl: "http://192.168.0.50:3100",
    centralHost: "192.168.1.10",
    determineSource: () => "192.168.1.67",
  });
  assert.equal(url, "http://192.168.1.67:3100");
});

test("composeRebootBaseUrl retombe sur l URL fournie si la détermination échoue", () => {
  const url = composeRebootBaseUrl({
    rebootUrl: "http://192.168.0.50:3000",
    centralHost: "192.168.1.10",
    determineSource: () => { throw new Error("refus"); },
  });
  assert.equal(url, "http://192.168.0.50:3000");
});

test("composeRebootBaseUrl refuse une URL reboot absente ou invalide", () => {
  assert.throws(() => composeRebootBaseUrl({ rebootUrl: null, centralHost: "192.168.1.10" }),
    { code: "MLC_SOURCE_ADDRESS_UNAVAILABLE" });
  assert.throws(() => composeRebootBaseUrl({ rebootUrl: "https://192.168.0.50:3000", centralHost: "192.168.1.10" }),
    { code: "MLC_SOURCE_ADDRESS_UNAVAILABLE" });
});

test("isIpv4Literal n accepte que des octets canoniques", () => {
  assert.equal(isIpv4Literal("192.168.1.67"), true);
  assert.equal(isIpv4Literal("192.168.01.67"), false);
  assert.equal(isIpv4Literal("256.1.1.1"), false);
  assert.equal(isIpv4Literal(""), false);
});
