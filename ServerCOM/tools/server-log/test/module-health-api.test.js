"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { createServerLogApp } = require("../app");
const { createModuleApiAuthMiddleware } = require("../lib/module-health-api");

const snapshot = {
  ok: true,
  collectedAt: "2026-07-18T12:00:00.000Z",
  cpu: { percentUsed: 34.5, loadAverage1m: 0.71 },
  memory: { percentUsed: 42.1, availableKb: 1048576 },
  temperature: { celsius: 61.2, status: "ok" },
  disk: { percentUsed: 70 },
  uptime: { seconds: 1234 },
  services: {
    servercom: { active: true },
    companion: { active: true },
  },
};

async function startFixture(overrides = {}) {
  const app = createServerLogApp({
    metricsCollector: overrides.metricsCollector || { collect: async () => snapshot },
    journalHub: { listLogSources: () => [] },
    moduleApiAuthMiddleware: overrides.moduleApiAuthMiddleware,
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } }),
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("GET /api/module/v1/health autorise Companion local sans clé configurée", async (t) => {
  const { server, url } = await startFixture({
    moduleApiAuthMiddleware: createModuleApiAuthMiddleware({ apiToken: "health-api-key" }),
  });
  t.after(() => server.close());

  const response = await fetch(`${url}/api/module/v1/health`);

  assert.equal(response.status, 200);
  assert.equal((await response.json()).version, 1);
  });

  test("le middleware refuse une source non-loopback sans accès de service", () => {
  const middleware = createModuleApiAuthMiddleware({ apiToken: "health-api-key" });
  let statusCode;
  let body;
  let nextCalled = false;
  const res = {
  status(code) {
  statusCode = code;
  return this;
  },
  json(value) {
  body = value;
  },
  };

  middleware({ socket: { remoteAddress: "192.0.2.12" }, headers: {} }, res, () => {
  nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(statusCode, 401);
  assert.equal(body.error.code, "MODULE_API_AUTH_REQUIRED");
  });

test("GET /api/module/v1/health expose le contrat v1 avec un appel authentifié", async (t) => {
  const { server, url } = await startFixture({
    moduleApiAuthMiddleware: createModuleApiAuthMiddleware({ apiToken: "health-api-key" }),
  });
  t.after(() => server.close());

  const response = await fetch(`${url}/api/module/v1/health`, {
    headers: { Authorization: "Bearer health-api-key" },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    version: 1,
    collectedAt: "2026-07-18T12:00:00.000Z",
    health: {
      cpuPercent: "34.5",
      cpuLoad1m: "0.71",
      memoryPercent: "42.1",
      memoryAvailableMb: "1024",
      temperatureC: "61.2",
      temperatureState: "ok",
      diskPercent: "70",
      uptimeSeconds: "1234",
      overallState: "ok",
      updatedAt: "2026-07-18T12:00:00.000Z",
    },
  });
});
