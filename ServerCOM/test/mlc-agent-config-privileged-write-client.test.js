"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createMlcAgentConfigProjectionClient } = require("../tools/mlc-agent-manager/app");

function createChild({ stdout = "", exitCode = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end(value) { child.stdinValue = value; } };
  child.kill = () => {};
  queueMicrotask(() => {
    if (stdout) child.stdout.emit("data", Buffer.from(stdout));
    child.emit("close", exitCode);
  });
  return child;
}

test("client privilégié délègue update-configuration au helper avec un payload JSON borné", async () => {
  const invocations = [];
  const child = createChild({
    stdout: JSON.stringify({
      ok: true,
      projection: {
        schemaVersion: 1,
        revision: "b".repeat(64),
        configuration: {
          enabled: false,
          central: { baseUrl: "https://mlc-central.example.invalid" },
          device: { publicId: "mlc-device-001" },
        },
      },
    }),
  });
  const mutation = {
    expectedRevision: "a".repeat(64),
    configuration: {
      enabled: false,
      central: { baseUrl: "https://mlc-central.example.invalid" },
    },
  };
  const client = createMlcAgentConfigProjectionClient({
    spawnImpl(command, args, options) {
      invocations.push({ command, args, options });
      return child;
    },
  });

  const projection = await client.updateConfiguration(mutation);

  assert.equal(child.stdinValue, JSON.stringify(mutation));
  assert.deepEqual(invocations, [{
    command: "/usr/bin/sudo",
    args: ["-n", "/usr/local/sbin/mlc-agent-configctl", "update-configuration"],
    options: { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  }]);
  assert.equal(projection.revision, "b".repeat(64));
});
