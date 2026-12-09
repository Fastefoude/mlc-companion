"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createPrivilegedClient } = require("../lib/privileged-client");

test("privilegedClient appelle uniquement une action Wi-Fi autorisée", async () => {
  const calls = [];
  const client = createPrivilegedClient({
    invoke: async (action, payload) => {
      calls.push({ action, payload });
      return { ok: true, changed: true };
    },
  });

  const result = await client.run("wifi-enable", {});

  assert.deepEqual(calls, [{ action: "wifi-enable", payload: {} }]);
  assert.equal(result.ok, true);
  await assert.rejects(
    () => client.run("shell", {}),
    (error) => error.code === "PRIVILEGED_ACTION_FORBIDDEN"
  );
});

test("privilegedClient autorise la lecture Wi-Fi expurgée", async () => {
  const client = createPrivilegedClient({
    invoke: async (action, payload) => ({ ok: true, action, payload, hostapd: "ssid=MLC\\n" }),
  });

  const result = await client.run("wifi-status");

  assert.equal(result.action, "wifi-status");
  assert.deepEqual(result.payload, {});
});
