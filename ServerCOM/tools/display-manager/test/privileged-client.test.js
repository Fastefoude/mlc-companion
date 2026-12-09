"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDisplayClient } = require("../lib/privileged-client");

test("display privileged client délègue uniquement status, rotation et veille au helper borné", async () => {
  const calls = [];
  const client = createDisplayClient({
    invoke: async (action, payload) => {
      calls.push({ action, payload });
      return { ok: true, action };
    },
  });

  assert.equal((await client.getStatus()).action, "status");
  assert.equal((await client.setRotation(180)).action, "set-rotation");
  assert.equal((await client.setSleep({ enabled: true, timeoutMinutes: 10 })).action, "set-sleep");
  assert.deepEqual(calls, [
    { action: "status", payload: {} },
    { action: "set-rotation", payload: { rotation: 180 } },
    { action: "set-sleep", payload: { enabled: true, timeoutMinutes: 10 } },
  ]);
});
