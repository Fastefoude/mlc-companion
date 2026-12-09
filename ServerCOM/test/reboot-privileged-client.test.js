"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createRebootClient, invokeRebootHelper } = require("../src/server/reboot-client");

function successfulChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end() {} };
  child.kill = () => {};
  queueMicrotask(() => {
    child.stdout.emit("data", Buffer.from('{"ok":true,"accepted":true}'));
    child.emit("close", 0);
  });
  return child;
}

test("le client de reboot ne délègue aucune donnée utilisateur au helper", async () => {
  const calls = [];
  const client = createRebootClient({
    invoke: async (...args) => {
      calls.push(args);
      return { ok: true, accepted: true };
    },
  });

  assert.deepEqual(await client.requestReboot(), { ok: true, accepted: true });
  assert.deepEqual(calls, [[]]);
});

test("le helper est appelé sans shell via sudo -n et son chemin absolu", async () => {
  const calls = [];
  const result = await invokeRebootHelper({
    spawnImpl(command, args, options) {
      calls.push({ command, args, options });
      return successfulChild();
    },
  });

  assert.deepEqual(result, { ok: true, accepted: true });
  assert.deepEqual(calls, [
    {
      command: "/usr/bin/sudo",
      args: ["-n", "/usr/local/sbin/mlc-rebootctl"],
      options: { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    },
  ]);
});
