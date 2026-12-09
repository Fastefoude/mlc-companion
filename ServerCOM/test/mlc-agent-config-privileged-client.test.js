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

test("client de projection délègue exclusivement read-projection au helper sudo borné", async () => {
  assert.equal(typeof createMlcAgentConfigProjectionClient, "function");
  const invocations = [];
  const client = createMlcAgentConfigProjectionClient({
    spawnImpl(command, args, options) {
      invocations.push({ command, args, options });
      return createChild({
        stdout: JSON.stringify({
          ok: true,
          projection: {
            schemaVersion: 1,
            revision: "a".repeat(64),
            configuration: {
              enabled: true,
              central: { baseUrl: "https://mlc-central.example.invalid" },
              device: { publicId: "mlc-device-001" },
            },
          },
        }),
      });
    },
  });

  const projection = await client.readProjection();

  assert.deepEqual(projection, {
    schemaVersion: 1,
    revision: "a".repeat(64),
    configuration: {
      enabled: true,
      central: { baseUrl: "https://mlc-central.example.invalid" },
      device: { publicId: "mlc-device-001" },
    },
  });
  assert.deepEqual(invocations, [{
    command: "/usr/bin/sudo",
    args: ["-n", "/usr/local/sbin/mlc-agent-configctl", "read-projection"],
    options: { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  }]);
});

test("client de projection expurge un échec du helper", async () => {
  const client = createMlcAgentConfigProjectionClient({
    spawnImpl() {
      return createChild({ stdout: JSON.stringify({ ok: false, error: { code: "DETAIL_INTERNE" } }), exitCode: 1 });
    },
  });

  await assert.rejects(client.readProjection(), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });
});

test("restartAgent accepte seulement un succès process et le JSON contractuel du helper", async () => {
  const invocations = [];
  const client = createMlcAgentConfigProjectionClient({
    spawnImpl(command, args, options) {
      invocations.push({ command, args, options });
      return createChild({
        stdout: JSON.stringify({
          status: "ok",
          verb: "restart",
          unit: "mlc-agent.service",
          checkedAt: "2030-01-15T11:55:00.000Z",
        }),
      });
    },
  });

  assert.deepEqual(await client.restartAgent(), { restarted: true });
  assert.deepEqual(invocations, [{
    command: "/usr/bin/sudo",
    args: ["-n", "/usr/bin/node", "/usr/local/sbin/mlc-agent-servicectl.mjs", "restart"],
    options: { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  }]);
});

test("restartAgent rejette JSON invalide, schéma incomplet ou incorrect, et code processus non nul", async (t) => {
  const invalidResults = [
    { stdout: "{", exitCode: 0, label: "JSON invalide" },
    { stdout: JSON.stringify({ status: "ok", verb: "restart", unit: "mlc-agent.service" }), exitCode: 0, label: "champ checkedAt absent" },
    { stdout: JSON.stringify({ status: "ok", verb: "restart", unit: "mlc-agent.service", checkedAt: "2030-01-15T11:55:00Z" }), exitCode: 0, label: "horodatage non canonique" },
    { stdout: JSON.stringify({ status: "accepted", verb: "restart", unit: "mlc-agent.service", checkedAt: "2030-01-15T11:55:00.000Z" }), exitCode: 0, label: "statut incorrect" },
    { stdout: JSON.stringify({ status: "ok", verb: "restart", unit: "mlc-agent.service", checkedAt: "2030-01-15T11:55:00.000Z", extra: true }), exitCode: 0, label: "champ supplémentaire" },
    { stdout: JSON.stringify({ status: "ok", verb: "restart", unit: "mlc-agent.service", checkedAt: "2030-01-15T11:55:00.000Z" }), exitCode: 8, label: "code processus non nul" },
  ];

  for (const scenario of invalidResults) {
    await t.test(scenario.label, async () => {
      const client = createMlcAgentConfigProjectionClient({
        spawnImpl() {
          return createChild(scenario);
        },
      });
      await assert.rejects(client.restartAgent(), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });
    });
  }
});
