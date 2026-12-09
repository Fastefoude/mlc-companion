"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMlcAgentConfigPrivilegedHelper } = require("../tools/mlc-agent-manager/app");

test("helper privilégié de projection compose le store avec le chemin fixe et l’identité mlc-agent", () => {
  assert.equal(typeof createMlcAgentConfigPrivilegedHelper, "function");
  const calls = [];
  const projection = {
    schemaVersion: 1,
    revision: "b".repeat(64),
    configuration: {
      enabled: false,
      central: { baseUrl: "https://mlc-central.example.invalid" },
      device: { publicId: "mlc-device-001" },
    },
  };
  const helper = createMlcAgentConfigPrivilegedHelper({
    resolveExpectedOwner: () => ({ uid: 0, gid: 4242 }),
    createStore(options) {
      calls.push(options);
      return { readProjection: () => projection };
    },
  });

  assert.deepEqual(helper.execute({ action: "read-projection", payload: {} }), {
    ok: true,
    projection,
  });
  assert.deepEqual(calls, [{
    configPath: "/etc/mlc-agent/agent.json",
    expectedOwner: { uid: 0, gid: 4242 },
  }]);
});
