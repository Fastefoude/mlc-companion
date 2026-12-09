"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createNetworkInterfaceProvider } = require("../lib/network-interface-provider");

test("networkInterfaceProvider expose les vrais noms Linux associés à leurs rôles", async () => {
  const provider = createNetworkInterfaceProvider({
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        wired: {
          controlLan: { ifname: "eth0" },
          externalAccess: { ifname: "eth1" },
        },
        wifiLocal: { ifname: "wlan0" },
      }),
    }),
  });

  assert.deepEqual(await provider(), [
    { ifname: "eth0", role: "controlLan", label: "LAN contrôle (eth0)" },
    { ifname: "eth1", role: "externalAccess", label: "Accès extérieur (eth1)" },
    { ifname: "wlan0", role: "wifiLocal", label: "Wi‑Fi local (wlan0)" },
  ]);
});
