"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrivilegedClient } = require("../lib/privileged-client");

test("privilegedClient délègue uniquement les actions modules autorisées", async () => {
  const calls = [];
  const client = createPrivilegedClient({
    invoke: async (action, payload) => {
      calls.push({ action, payload });
      return { ok: true, action };
    },
  });

  assert.equal((await client.listModules()).action, "list");
  assert.equal((await client.importModule("0123456789abcdef0123456789abcdef")).action, "import");
  assert.equal((await client.exportModule("generic-http-3.1.0")).action, "export");
  assert.equal((await client.quarantineModule("generic-http-3.1.0")).action, "quarantine");
  assert.deepEqual(calls, [
    { action: "list", payload: {} },
    { action: "import", payload: { token: "0123456789abcdef0123456789abcdef" } },
    { action: "export", payload: { moduleId: "generic-http-3.1.0" } },
    { action: "quarantine", payload: { moduleId: "generic-http-3.1.0" } },
  ]);
});
