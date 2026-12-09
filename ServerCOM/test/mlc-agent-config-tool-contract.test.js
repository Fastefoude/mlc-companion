"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMlcAgentManagerApp } = require("../tools/mlc-agent-manager/app");

function createTrackedConfigStore() {
  const calls = { read: 0, write: 0 };
  return {
    calls,
    read() {
      calls.read += 1;
      throw new Error("La configuration ne doit pas être lue pour une requête refusée.");
    },
    write() {
      calls.write += 1;
      throw new Error("La configuration ne doit pas être écrite pour une requête refusée.");
    },
  };
}

function createProjectionStore() {
  const calls = { read: 0, write: 0 };
  const projection = {
    schemaVersion: 1,
    revision: "b".repeat(64),
    configuration: {
      enabled: true,
      central: { baseUrl: "https://mlc-central.example.invalid" },
      device: { publicId: "mlc-device-001" },
    },
    identity: {
      enrollmentState: "enrolled",
      certificate: {
        publicKeySha256: "c".repeat(64),
        expiresAt: "2030-01-01T00:00:00.000Z",
      },
    },
    agent: {
      version: "0.0.0",
      serviceState: "unknown",
      lastSuccessfulCentralContactAt: null,
      lastErrorCode: null,
    },
  };
  return {
    calls,
    readProjection() {
      calls.read += 1;
      return projection;
    },
  };
}

async function startApp(t, { agentConfigStore } = {}) {
  const app = createMlcAgentManagerApp({
    agentConfigStore,
    authorize: (request) => request.headers.authorization === "Bearer administrator-test",
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function request(origin, path, options = {}) {
  return fetch(`${origin}${path}`, options);
}

test("outil mlc-agent refuse toute requête sans session avant l’accès à la configuration", async (t) => {
  const agentConfigStore = createTrackedConfigStore();
  const origin = await startApp(t, { agentConfigStore });

  const response = await request(origin, "/config", { method: "PATCH" });

  assert.deepEqual(agentConfigStore.calls, { read: 0, write: 0 });
  assert.equal(response.status, 401);
});

test("outil mlc-agent retourne uniquement une projection non secrète après authentification", async (t) => {
  const agentConfigStore = createProjectionStore();
  const origin = await startApp(t, { agentConfigStore });

  const response = await request(origin, "/config", {
    headers: { authorization: "Bearer administrator-test" },
  });

  assert.deepEqual(agentConfigStore.calls, { read: 1, write: 0 });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    projection: {
      schemaVersion: 1,
      revision: "b".repeat(64),
      configuration: {
        enabled: true,
        central: { baseUrl: "https://mlc-central.example.invalid" },
        device: { publicId: "mlc-device-001" },
      },
      identity: {
        enrollmentState: "enrolled",
        certificate: {
          publicKeySha256: "c".repeat(64),
          expiresAt: "2030-01-01T00:00:00.000Z",
        },
      },
      agent: {
        version: "0.0.0",
        serviceState: "unknown",
        lastSuccessfulCentralContactAt: null,
        lastErrorCode: null,
      },
    },
  });
});

test("outil mlc-agent refuse un contenu non JSON avant parsing et accès à la configuration", async (t) => {
  const agentConfigStore = createTrackedConfigStore();
  const origin = await startApp(t, { agentConfigStore });

  const response = await request(origin, "/config", {
    method: "PATCH",
    headers: {
      authorization: "Bearer administrator-test",
      "content-type": "text/plain; charset=utf-8",
    },
    body: "not-json",
  });

  assert.deepEqual(agentConfigStore.calls, { read: 0, write: 0 });
  assert.equal(response.status, 415);
  assert.deepEqual(await response.json(), { ok: false, error: { code: "MLC_AGENT_CONTENT_TYPE_INVALID" } });
});

test("outil mlc-agent refuse une route inconnue en JSON avant l’accès à la configuration", async (t) => {
  const agentConfigStore = createTrackedConfigStore();
  const origin = await startApp(t, { agentConfigStore });

  const response = await request(origin, "/unknown", {
    headers: { authorization: "Bearer administrator-test" },
  });

  assert.deepEqual(agentConfigStore.calls, { read: 0, write: 0 });
  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type") || "", /^application\/json/);
  assert.deepEqual(await response.json(), { ok: false, error: { code: "MLC_AGENT_ROUTE_NOT_FOUND" } });
});

test("outil mlc-agent refuse une méthode inconnue avant l’accès à la configuration", async (t) => {
  const agentConfigStore = createTrackedConfigStore();
  const origin = await startApp(t, { agentConfigStore });

  const response = await request(origin, "/config", {
    method: "DELETE",
    headers: { authorization: "Bearer administrator-test" },
  });

  assert.deepEqual(agentConfigStore.calls, { read: 0, write: 0 });
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { ok: false, error: { code: "MLC_AGENT_METHOD_NOT_ALLOWED" } });
});

const forbiddenMutationCases = [
  {
    name: "clé inconnue",
    body: {
      expectedRevision: "a".repeat(64),
      configuration: { enabled: true, central: { baseUrl: "https://mlc-central.example.invalid" }, unexpected: true },
    },
  },
  {
    name: "champ secret",
    body: {
      expectedRevision: "a".repeat(64),
      configuration: { enabled: true, central: { baseUrl: "https://mlc-central.example.invalid" }, bootstrap: "must-not-pass" },
    },
  },
  {
    name: "identité système modifiée",
    body: {
      expectedRevision: "a".repeat(64),
      configuration: {
        enabled: true,
        central: { baseUrl: "https://mlc-central.example.invalid" },
        device: { publicId: "other-device" },
      },
    },
  },
  {
    name: "URL centrale non conforme",
    body: {
      expectedRevision: "a".repeat(64),
      configuration: { enabled: true, central: { baseUrl: "http://mlc-central.example.invalid/api?token=forbidden" } },
    },
  },
];

for (const candidate of forbiddenMutationCases) {
  test(`outil mlc-agent refuse ${candidate.name} avant l’accès à la configuration`, async (t) => {
    const agentConfigStore = createTrackedConfigStore();
    const origin = await startApp(t, { agentConfigStore });
    const response = await request(origin, "/config", {
      method: "PATCH",
      headers: {
        authorization: "Bearer administrator-test",
        "content-type": "application/json",
      },
      body: JSON.stringify(candidate.body),
    });

    assert.deepEqual(agentConfigStore.calls, { read: 0, write: 0 });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { ok: false, error: { code: "MLC_AGENT_CONFIG_INVALID" } });
  });
}
