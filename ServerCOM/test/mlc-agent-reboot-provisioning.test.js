"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createRebootBootstrapInstaller } = require("../tools/mlc-agent-manager/reboot-provisioning");

const ENROLLMENT = Object.freeze({ host: "192.168.1.10", port: 8443, code: "mlc1.fixture" });

function externalIpv4(address) {
  return { eth0: [{ family: "IPv4", internal: false, address }] };
}

test("l origine reboot est résolue au dépôt de l invitation, pas figée au démarrage", async () => {
  const calls = [];
  const installer = createRebootBootstrapInstaller({
    client: { installBootstrap: async (input) => { calls.push(input); return { projection: {} }; } },
    httpPort: 3000,
    interfaces: () => externalIpv4("192.168.1.67"),
  });

  const result = await installer.installBootstrap(ENROLLMENT);

  assert.deepEqual(calls, [{ ...ENROLLMENT, rebootUrl: "http://192.168.1.67:3000" }]);
  assert.deepEqual(result, { projection: {}, rebootChannelRequested: true });
});

test("sans IPv4 externe au dépôt, l installateur ne prétend pas disposer d un canal reboot", async () => {
  const calls = [];
  const installer = createRebootBootstrapInstaller({
    client: { installBootstrap: async (input) => { calls.push(input); return { projection: {} }; } },
    httpPort: 3000,
    interfaces: () => ({ lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }] }),
  });

  const result = await installer.installBootstrap(ENROLLMENT);

  assert.deepEqual(calls, [{ ...ENROLLMENT, rebootUrl: null }]);
  assert.deepEqual(result, { projection: {}, rebootChannelRequested: false });
});
