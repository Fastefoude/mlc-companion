"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNetworkInterfaceProvider } = require("../lib/network-interface-provider");

test("networkInterfaceProvider ignore les rôles sans nom Linux valide", async () => {
  const provider = createNetworkInterfaceProvider({
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ wired: { controlLan: { ifname: "eth0" } }, wifiLocal: {} }),
    }),
  });

  assert.deepEqual(await provider(), [
    { ifname: "eth0", role: "controlLan", label: "LAN contrôle (eth0)" },
  ]);
});
