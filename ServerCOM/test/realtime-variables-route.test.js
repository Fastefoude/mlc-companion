"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { bearerToken, project, registerRealtimeVariablesRoute } = require("../src/server/realtime-variables-route");
const { createRealtimeVariablesProvider } = require("../src/server/realtime-variables-provider");

const TOKEN = "a".repeat(64);

function createApp() {
  const routes = new Map();
  return {
    get(path, handler) { routes.set(`GET ${path}`, handler); },
    async invoke(method, path, authorization, extraHeaders = {}) {
      const response = {
        statusCode: 200,
        headers: {},
        status(code) { this.statusCode = code; return this; },
        setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
        json(body) { this.body = body; return this; },
      };
      const handler = routes.get(`${method} ${path}`);
      if (!handler) return { statusCode: 404 };
      await handler({ headers: authorization ? { authorization, ...extraHeaders } : extraHeaders }, response);
      return response;
    },
  };
}

test("la projection rejette les instants ISO non canoniques et ne tronque pas les sorties", () => {
  const valid = {
    formatVersion: 1,
    collectedAt: "2026-12-12T18:45:00.000Z",
    variables: { systemBootedAt: "2026-12-12T10:00:00.000Z" },
  };
  assert.equal(project({ ...valid, collectedAt: "2026-02-30T18:45:00.000Z" }), null);
  assert.deepEqual(project({ ...valid, variables: { systemBootedAt: "2026-12-12T10:00:00.000Z", "companion.version": `v${"a".repeat(128)}` } }), valid);
});

test("les variantes de bearer refusées sont indistinguables et ne déclenchent aucune collecte", async () => {
  const app = createApp();
  let collects = 0;
  let checks = 0;
  registerRealtimeVariablesRoute(app, {
    verifyToken: async () => { checks += 1; return false; },
    provider: { collect: async () => { collects += 1; return {}; } },
  });
  const invalid = [undefined, "Bearer", "bearer " + TOKEN, `Bearer ${"g".repeat(64)}`, `Bearer ${"a".repeat(63)}`, `Bearer ${"b".repeat(64)}`];
  const responses = await Promise.all(invalid.map((header) => app.invoke("GET", "/api/telemetry/v1/realtime-variables", header)));
  for (const response of responses) {
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.body, { ok: false, error: { code: "REALTIME_VARIABLES_AUTH_REQUIRED" } });
  }
  assert.equal(collects, 0);
  assert.equal(checks, 1);
  assert.equal(bearerToken(`Bearer ${TOKEN}`), TOKEN);
});

test("la route est GET seule et un provider absent ne révèle aucun détail", async () => {
  const app = createApp();
  registerRealtimeVariablesRoute(app, { verifyToken: async () => true });
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    assert.equal((await app.invoke(method, "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`)).statusCode, 404);
  }
  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, { ok: false, error: { code: "REALTIME_VARIABLES_UNAVAILABLE" } });
});


test("la route I4 refuse le bearer absent sans collecter", async () => {
  const app = createApp();
  let collects = 0;
  registerRealtimeVariablesRoute(app, {
    verifyToken: async () => true,
    provider: { collect: async () => { collects += 1; return {}; } },
  });

  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables");
  assert.equal(response.statusCode, 401);
  assert.deepEqual(response.body, { ok: false, error: { code: "REALTIME_VARIABLES_AUTH_REQUIRED" } });
  assert.equal(collects, 0);
});

test("la route étend le contrat v1 avec les Tool Variables déclarées, leurs états et leur date réelle", async () => {
  const app = createApp();
  registerRealtimeVariablesRoute(app, {
    verifyToken: async (token) => token === TOKEN,
    provider: { collect: async () => ({
      formatVersion: 1,
      collectedAt: "2026-12-12T18:45:00.000Z",
      errors: ["token=sentinel"],
      variables: { systemBootedAt: "2026-12-12T10:00:00.000Z", password: "sentinel" },
      monitor: [
        { key: "videoproj.on", type: "boolean", state: "available", readAt: "2026-12-12T18:44:59.000Z", value: true },
        { key: "videoproj.hours", type: "number", state: "pending", readAt: "2026-12-12T18:44:59.000Z" },
        { key: "companion.version", type: "string", state: "error", readAt: "2026-12-12T18:44:59.000Z", error: "variable_introuvable" },
      ],
    }) },
  });

  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    formatVersion: 2,
    collectedAt: "2026-12-12T18:45:00.000Z",
    variables: { systemBootedAt: "2026-12-12T10:00:00.000Z" },
    toolVariables: [
      { key: "videoproj.on", type: "boolean", state: "available", readAt: "2026-12-12T18:44:59.000Z", value: true },
      { key: "videoproj.hours", type: "number", state: "pending", readAt: "2026-12-12T18:44:59.000Z" },
      { key: "companion.version", type: "string", state: "error", readAt: "2026-12-12T18:44:59.000Z", error: "variable_introuvable" },
    ],
  });
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
});

test("une source indisponible renvoie une erreur stable sans détail", async () => {
  const app = createApp();
  registerRealtimeVariablesRoute(app, {
    verifyToken: async () => true,
    provider: { collect: async () => { throw new Error("token=sentinel /secret"); } },
  });
  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, { ok: false, error: { code: "REALTIME_VARIABLES_UNAVAILABLE" } });
});

test("le provider local reconstruit le format télémétrique existant avant projection", async () => {
  const provider = createRealtimeVariablesProvider({
    metricsCollector: { collect: async () => ({
      collectedAt: "2026-12-12T18:45:00.000Z",
      uptime: { seconds: 60 },
      host: { hostname: "servercom" },
      cpu: {}, memory: {}, temperature: {}, disk: {}, services: {},
    }) },
    variableProvider: { collect: async () => ({
      variables: { "companion.version": "5.1.0", password: "sentinel" },
      errors: [{ code: "source-error", token: "sentinel" }],
    }) },
  });

  const snapshot = await provider.collect();
  assert.deepEqual(snapshot, {
    formatVersion: 1,
    collectedAt: "2026-12-12T18:45:00.000Z",
    host: "servercom",
    services: {},
    health: {
      cpuPercent: null, cpuLoad1m: null, memoryPercent: null, memoryAvailableMb: null,
      temperatureC: null, temperatureState: "unavailable", diskPercent: null, overallState: "critical",
    },
    variables: {
      "companion.version": "5.1.0",
      password: "sentinel",
      systemBootedAt: "2026-12-12T18:44:00.000Z",
    },
    errors: [{ code: "source-error", token: "sentinel" }],
  });
});

test("la route transmet uniquement une actualisation daily corrélée validée", async () => {
  const app = createApp();
  const collection = { kind: "daily-refresh", requestId: "33333333-3333-4333-8333-333333333333", deviceId: "44444444-4444-4444-8444-444444444444", completedAt: "2026-12-12T18:45:00.000Z" };
  let received = null;
  registerRealtimeVariablesRoute(app, { verifyToken: async () => true, provider: { collect: async (options) => { received = options; return { formatVersion: 1, collectedAt: "2026-12-12T18:45:00.000Z", variables: { systemBootedAt: "2026-12-12T10:00:00.000Z" }, monitor: [], collection }; } } });
  const headers = { "x-mlc-refresh-request-id": collection.requestId, "x-mlc-refresh-device-id": collection.deviceId, "x-mlc-refresh-completed-at": collection.completedAt };
  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`, headers);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(received, { forceDaily: true, collection });
  assert.deepEqual(response.body.collection, collection);
});

test("les échecs 503 émettent seulement des codes fermés et le journal ne bloque pas la route", async () => {
  const secret = "token=synthetic-secret headers=synthetic payload=synthetic variable.name=synthetic /synthetic https://synthetic.invalid Error: synthetic";
  const cases = [
    {
      name: "dependency",
      options: { verifyToken: async () => true },
      headers: {},
      expected: "REALTIME_VARIABLES_DEPENDENCY_UNAVAILABLE",
    },
    {
      name: "verification",
      options: { verifyToken: async () => { throw new Error(secret); }, provider: { collect: async () => ({}) } },
      headers: {},
      expected: "REALTIME_VARIABLES_VERIFICATION_FAILED",
    },
    {
      name: "refresh headers",
      options: { verifyToken: async () => true, provider: { collect: async () => ({}) } },
      headers: { "x-mlc-refresh-request-id": secret },
      expected: "REALTIME_VARIABLES_REFRESH_HEADERS_INVALID",
    },
    {
      name: "provider collection",
      options: { verifyToken: async () => true, provider: { collect: async () => { throw new Error(secret); } } },
      headers: {},
      expected: "REALTIME_VARIABLES_PROVIDER_COLLECTION_FAILED",
    },
    {
      name: "projection",
      options: { verifyToken: async () => true, provider: { collect: async () => ({ formatVersion: 1, collectedAt: "bad", variables: {} }) } },
      headers: {},
      expected: "REALTIME_VARIABLES_PROJECTION_FAILED",
    },
    {
      name: "unexpected exception",
      options: { verifyToken: async () => true, provider: { collect: async () => { const value = {}; Object.defineProperty(value, "formatVersion", { get() { throw new Error(secret); } }); return value; } } },
      headers: {},
      expected: "REALTIME_VARIABLES_EXCEPTION",
    },
  ];

  for (const scenario of cases) {
    const app = createApp();
    const events = [];
    registerRealtimeVariablesRoute(app, {
      ...scenario.options,
      logger: { warn: (...args) => events.push(args) },
    });
    const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`, scenario.headers);
    assert.equal(response.statusCode, 503, scenario.name);
    assert.deepEqual(response.body, { ok: false, error: { code: "REALTIME_VARIABLES_UNAVAILABLE" } }, scenario.name);
    assert.deepEqual(events, [["REALTIME_VARIABLES_UNAVAILABLE", scenario.expected]], scenario.name);
    assert.equal(JSON.stringify(events).includes(secret), false, scenario.name);
  }

  const app = createApp();
  registerRealtimeVariablesRoute(app, {
    verifyToken: async () => true,
    provider: { collect: async () => { throw new Error(secret); } },
    logger: { warn: () => { throw new Error(secret); } },
  });
  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, { ok: false, error: { code: "REALTIME_VARIABLES_UNAVAILABLE" } });
});

test("un succès ne journalise aucun événement 503", async () => {
  const app = createApp();
  const events = [];
  registerRealtimeVariablesRoute(app, {
    verifyToken: async () => true,
    provider: { collect: async () => ({ formatVersion: 1, collectedAt: "2026-12-12T18:45:00.000Z", variables: { systemBootedAt: "2026-12-12T10:00:00.000Z" } }) },
    logger: { warn: (...args) => events.push(args) },
  });
  const response = await app.invoke("GET", "/api/telemetry/v1/realtime-variables", `Bearer ${TOKEN}`);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(events, []);
});
