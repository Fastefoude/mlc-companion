"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { createServerLogApp } = require("../app");

async function startApp(declarationStore) {
  const app = createServerLogApp({
    metricsCollector: { collect: async () => ({ ok: true }) },
    journalHub: { listLogSources: () => [] },
    declarationStore,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("Tool Variables expose et remplace la déclaration versionnée via une API authentifiée Server Log", async (t) => {
  const calls = [];
  const initial = {
    schemaVersion: 1,
    revision: "a".repeat(64),
    configuration: { formatVersion: 1, cadenceSeconds: 30, variables: [] },
  };
  const next = {
    schemaVersion: 1,
    revision: "b".repeat(64),
    configuration: {
      formatVersion: 1,
      cadenceSeconds: 30,
      variables: [{ key: "videoproj.on", source: "companion-custom", variableId: "On", type: "boolean" }],
    },
  };
  const { server, url } = await startApp({
    read: () => initial,
    replace: (payload) => {
      calls.push(payload);
      return next;
    },
  });
  t.after(() => server.close());

  const getResponse = await fetch(`${url}/api/telemetry/v1/declarations`);
  const putResponse = await fetch(`${url}/api/telemetry/v1/declarations`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      expectedRevision: initial.revision,
      configuration: next.configuration,
    }),
  });

  assert.deepEqual(await getResponse.json(), initial);
  assert.equal(putResponse.status, 200);
  assert.deepEqual(await putResponse.json(), next);
  assert.deepEqual(calls, [{ expectedRevision: initial.revision, configuration: next.configuration }]);
});
