"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerConfigProjectionRoute } = require("../src/server/config-projection-route");

const TOKEN = "a".repeat(64);
const REVISION = "b".repeat(64);

function routeUnderTest(deps) {
  let handler = null;
  registerConfigProjectionRoute({ get(path, callback) { assert.equal(path, "/api/config-projection"); handler = callback; } }, deps);
  assert.equal(typeof handler, "function");
  return handler;
}

async function invoke(handler, authorization) {
  let statusCode = null;
  let body = null;
  await handler({ headers: authorization ? { authorization } : {} }, {
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; },
  });
  return { statusCode, body };
}

test("la route de projection exige le Bearer ServerCOM et ne lit rien sans authentification", async () => {
  let reads = 0;
  const handler = routeUnderTest({
    verifyToken: async () => true,
    projectionClient: { readProjection: async () => { reads += 1; return {}; } },
  });

  const response = await invoke(handler);

  assert.deepEqual(response, { statusCode: 401, body: { ok: false, error: { code: "CONFIG_PROJECTION_AUTH_REQUIRED" } } });
  assert.equal(reads, 0);
});

test("la route de projection renvoie seulement la projection expurgée après authentification", async () => {
  const handler = routeUnderTest({
    verifyToken: async (token) => token === TOKEN,
    projectionClient: {
      readProjection: async () => ({
        schemaVersion: 1,
        revision: REVISION,
        configuration: {
          enabled: true,
          central: { baseUrl: "https://mlc-central.example.invalid" },
          device: { publicId: "mlc-device-001" },
          token: "secret-never-returned",
        },
      }),
    },
  });

  const response = await invoke(handler, `Bearer ${TOKEN}`);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    ok: true,
    projection: {
      schemaVersion: 1,
      revision: REVISION,
      configuration: {
        enabled: true,
        central: { baseUrl: "https://mlc-central.example.invalid" },
        device: { publicId: "mlc-device-001" },
      },
    },
  });
  assert.doesNotMatch(JSON.stringify(response.body), /secret|token|credential|password/i);
});

test("la route expurge les refus et indisponibilités de lecture", async () => {
  const handler = routeUnderTest({
    verifyToken: async () => { throw new Error("secret helper detail"); },
    projectionClient: { readProjection: async () => { throw new Error("ne doit pas être appelé"); } },
  });

  const response = await invoke(handler, `Bearer ${TOKEN}`);

  assert.deepEqual(response, { statusCode: 503, body: { ok: false, error: { code: "CONFIG_PROJECTION_UNAVAILABLE" } } });
});
