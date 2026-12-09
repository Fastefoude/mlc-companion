"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createMlcAgentManagerApp } = require("../tools/mlc-agent-manager/app");

function request(server, { method, path, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const client = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      method,
      path,
      headers,
    }, (response) => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { responseBody += chunk; });
      response.on("end", () => resolve({ statusCode: response.statusCode, body: JSON.parse(responseBody) }));
    });
    client.on("error", reject);
    if (body !== undefined) client.write(JSON.stringify(body));
    client.end();
  });
}

function mutation() {
  return {
    expectedRevision: "a".repeat(64),
    configuration: {
      enabled: false,
      central: { baseUrl: "https://mlc-central.example.invalid" },
    },
  };
}

async function withServer(app, callback) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await callback(server);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("mutation réussie émet un audit expurgé avec acteur, révisions et noms de champs", async () => {
  const records = [];
  const app = createMlcAgentManagerApp({
    authorize: () => true,
    getActor: () => "administrator-001",
    audit: { record: (event) => records.push(event) },
    agentConfigStore: {
      updateConfiguration: async () => ({
        schemaVersion: 1,
        revision: "b".repeat(64),
        configuration: {
          enabled: false,
          central: { baseUrl: "https://mlc-central.example.invalid" },
          device: { publicId: "mlc-device-001" },
        },
      }),
    },
  });

  await withServer(app, async (server) => {
    const response = await request(server, {
      method: "PATCH",
      path: "/config",
      headers: { "content-type": "application/json" },
      body: mutation(),
    });
    assert.equal(response.statusCode, 200);
  });

  assert.deepEqual(records, [{
    event: "mlc_agent.configuration.updated",
    actor: "administrator-001",
    previousRevision: "a".repeat(64),
    revision: "b".repeat(64),
    fields: ["central.baseUrl", "enabled"],
    result: "success",
  }]);
});

test("conflit de mutation émet un audit expurgé et ne révèle rien au client", async () => {
  const records = [];
  const conflict = new Error("interne");
  conflict.code = "MLC_AGENT_CONFIG_CONFLICT";
  conflict.currentRevision = "c".repeat(64);
  const app = createMlcAgentManagerApp({
    authorize: () => true,
    getActor: () => "administrator-001",
    audit: { record: (event) => records.push(event) },
    agentConfigStore: { updateConfiguration: async () => { throw conflict; } },
  });

  await withServer(app, async (server) => {
    const response = await request(server, {
      method: "PATCH",
      path: "/config",
      headers: { "content-type": "application/json" },
      body: mutation(),
    });
    assert.deepEqual(response, {
      statusCode: 409,
      body: { ok: false, error: { code: "MLC_AGENT_CONFIG_CONFLICT" } },
    });
  });

  assert.deepEqual(records, [{
    event: "mlc_agent.configuration.conflict",
    actor: "administrator-001",
    expectedRevision: "a".repeat(64),
    currentRevision: "c".repeat(64),
    result: "conflict",
  }]);
});
