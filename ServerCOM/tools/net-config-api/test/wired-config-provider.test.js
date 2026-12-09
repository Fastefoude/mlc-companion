"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createWiredConfigProvider } = require("../lib/wired-config-provider");

const staticConfig = {
  role: "controlLan",
  mode: "static",
  address: "192.168.50.10/24",
  gateway: null,
  dns: [],
};

test("wiredConfigProvider résout le rôle avant d'appeler le helper", async () => {
  let call;
  const statusProvider = async () => ({
    ok: true,
    wired: {
      mappingState: "resolved",
      controlLan: { ifname: "eth0", confidence: "high", bus: "platform" },
      externalAccess: { ifname: "eth1", confidence: "high", bus: "usb" },
    },
  });
  const provider = createWiredConfigProvider({
    privilegedClient: { run: async (action, payload) => { call = { action, payload }; return { ok: true, changed: true }; } },
    statusProvider,
    settleMs: 0,
  });

  const result = await provider(staticConfig);

  assert.equal(call.action, "wired-config");
  assert.equal(call.payload.ifname, "eth0");
  assert.equal(call.payload.role, "controlLan");
  assert.equal(result.ok, true);
});

test("wiredConfigProvider refuse un mapping ambigu", async () => {
  const provider = createWiredConfigProvider({
    privilegedClient: { run: async () => { throw new Error("ne doit pas être appelé"); } },
    statusProvider: async () => ({ ok: true, wired: { mappingState: "ambiguous" } }),
    settleMs: 0,
  });

  await assert.rejects(
    () => provider(staticConfig),
    (error) => error.code === "WIRED_ROLE_UNRESOLVED"
  );
});
