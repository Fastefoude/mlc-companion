"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMlcAgentConfigPrivilegedHelper } = require("../tools/mlc-agent-manager/app");

test("helper privilégié délègue exclusivement update-configuration au store fixé", () => {
  const calls = [];
  const mutation = {
    expectedRevision: "a".repeat(64),
    configuration: {
      enabled: false,
      central: { baseUrl: "https://mlc-central.example.invalid" },
    },
  };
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
      calls.push({ options });
      return {
        updateConfiguration(value) {
          calls.push({ mutation: value });
          return projection;
        },
      };
    },
  });

  assert.deepEqual(helper.execute({ action: "update-configuration", payload: mutation }), {
    ok: true,
    projection,
  });
  assert.deepEqual(calls, [
    { options: { configPath: "/etc/mlc-agent/agent.json", expectedOwner: { uid: 0, gid: 4242 } } },
    { mutation },
  ]);
});
