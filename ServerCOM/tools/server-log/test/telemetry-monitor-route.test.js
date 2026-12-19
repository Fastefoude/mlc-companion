"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createServerLogApp } = require("../app");

function invoke(app, { method, url }) {
  return new Promise((resolve, reject) => {
    const headers = {};
    const res = {
      statusCode: 200,
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      getHeader(name) { return headers[name.toLowerCase()]; },
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ statusCode: this.statusCode, body }); return this; },
      end() { resolve({ statusCode: this.statusCode }); },
    };
    const req = { method, url, originalUrl: url, headers: {}, query: {}, get: () => undefined };
    try { app(req, res); } catch (error) { reject(error); }
  });
}

test("la route de moniteur est derrière le contrôle d'accès et ne publie que le moniteur", async () => {
  let protectedRouteReached = false;
  const app = createServerLogApp({
    metricsCollector: { collect: async () => ({ ok: true }) },
    journalHub: { listLogSources: () => [] },
    authMiddleware: (_req, _res, next) => { protectedRouteReached = true; next(); },
    telemetryVariablesProvider: { collect: async () => ({ variables: { secret: "never-returned" }, errors: [], monitor: [{ key: "videoproj.on", state: "available", value: true, readAt: "2030-01-15T12:00:00.000Z" }] }) },
  });

  const response = await invoke(app, { method: "GET", url: "/api/telemetry/v1/monitor" });

  assert.equal(protectedRouteReached, true);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { monitor: [{ key: "videoproj.on", state: "available", value: true, readAt: "2030-01-15T12:00:00.000Z" }] });
});

test("la route de moniteur masque les erreurs de collecte", async () => {
  const app = createServerLogApp({
    metricsCollector: { collect: async () => ({ ok: true }) },
    journalHub: { listLogSources: () => [] },
    telemetryVariablesProvider: { collect: async () => { throw new Error("secret transport detail"); } },
  });

  const response = await invoke(app, { method: "GET", url: "/api/telemetry/v1/monitor" });

  assert.deepEqual(response, { statusCode: 503, body: { ok: false, error: { code: "TELEMETRY_MONITOR_UNAVAILABLE" } } });
});
