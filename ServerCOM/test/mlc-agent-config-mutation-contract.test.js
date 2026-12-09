"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMlcAgentManagerApp } = require("../tools/mlc-agent-manager/app");

function createConflictStore() {
  const calls = { read: 0, update: 0 };
  return {
    calls,
    readProjection() {
      calls.read += 1;
      throw new Error("La lecture ne doit pas être appelée pour un conflit de révision.");
    },
    updateConfiguration() {
      calls.update += 1;
      const error = new Error("MLC_AGENT_CONFIG_CONFLICT");
      error.code = "MLC_AGENT_CONFIG_CONFLICT";
      error.currentRevision = "b".repeat(64);
      throw error;
    },
  };
}

async function startApp(t, agentConfigStore) {
  const app = createMlcAgentManagerApp({
    agentConfigStore,
    authorize: (request) => request.headers.authorization === "Bearer administrator-test",
    getActor: () => "administrator-test",
    audit: { record: () => {} },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("mutation mlc-agent retourne un conflit expurgé sans relire ni publier", async (t) => {
  const agentConfigStore = createConflictStore();
  const origin = await startApp(t, agentConfigStore);

  const response = await fetch(`${origin}/config`, {
    method: "PATCH",
    headers: {
      authorization: "Bearer administrator-test",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      expectedRevision: "a".repeat(64),
      configuration: {
        enabled: false,
        central: { baseUrl: "https://mlc-central.example.invalid" },
      },
    }),
  });

  assert.deepEqual(agentConfigStore.calls, { read: 0, update: 1 });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    ok: false,
    error: { code: "MLC_AGENT_CONFIG_CONFLICT" },
  });
});
