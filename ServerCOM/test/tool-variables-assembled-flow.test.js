"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { createTelemetryVariableDeclarationsStore } = require("../tools/server-log/lib/telemetry-variable-declarations-store");
const { createTelemetryVariablesProvider } = require("../tools/server-log/lib/telemetry-variables-provider");
const { createRealtimeVariablesProvider } = require("../src/server/realtime-variables-provider");
const { registerRealtimeVariablesRoute } = require("../src/server/realtime-variables-route");

const TOKEN = "a".repeat(64);
const DEVICE = { id: "11111111-1111-4111-8111-111111111111", devicePublicId: "mlc-agent-mtls-001" };
const EVENT_ID = "22222222-2222-4222-8222-222222222222";

function createRouteApp() {
  let handler;
  return {
    get(path, callback) { if (path === "/api/telemetry/v1/realtime-variables") handler = callback; },
    async invoke() {
      const response = {
        statusCode: null,
        headers: {},
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
        json(body) { this.body = body; return this; },
      };
      await handler({ headers: { authorization: `Bearer ${TOKEN}` } }, response);
      return response;
    },
  };
}

async function invokeCentral(server, body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]);
  request.method = "POST";
  request.url = "/api/agent/v1/mtls/events";
  request.headers = { "content-type": "application/json" };
  let finish;
  const complete = new Promise((resolve) => { finish = resolve; });
  const response = { writeHead(statusCode) { this.statusCode = statusCode; }, end(chunk = "") { this.body = chunk; finish(this); } };
  server.emit("request", request, response);
  return complete;
}

test("le flux assemblé transporte la déclaration réelle étiquetée et une unité jusqu'à la lecture Influx", async () => {
  const configuration = {
    formatVersion: 1,
    cadenceSeconds: 30,
    variables: [
      { key: "companion.version", label: "Version Bitfocus Companion", source: "companion-variable", connectionLabel: "internal", variableId: "version", type: "string" },
      { key: "videoproj.hours", label: "Heures", unit: "h", source: "companion-custom", variableId: "hours", type: "number" },
    ],
  };
  const declarationStore = createTelemetryVariableDeclarationsStore({
    configPath: "fixture.json",
    filesystem: { readFileSync: () => JSON.stringify(configuration) },
  });
  const monitorProvider = createTelemetryVariablesProvider({
    declarationStore,
    reader: { read: async () => ({ variables: { "companion.version": "5.1.0", "videoproj.hours": 421 }, errors: [] }) },
    now: () => Date.parse("2030-01-15T12:00:00.000Z"),
  });
  const realtimeProvider = createRealtimeVariablesProvider({
    metricsCollector: { collect: async () => ({ collectedAt: "2030-01-15T12:00:00.000Z", uptime: { seconds: 60 }, host: { hostname: "servercom" }, cpu: {}, memory: {}, temperature: {}, disk: {}, services: {} }) },
    variableProvider: monitorProvider,
  });
  const app = createRouteApp();
  registerRealtimeVariablesRoute(app, { verifyToken: async () => true, provider: realtimeProvider });

  const servercomResponse = await app.invoke();
  assert.equal(servercomResponse.statusCode, 200);
  assert.equal(servercomResponse.body.formatVersion, 2);
  assert.deepEqual(servercomResponse.body.toolVariables, [
    { key: "companion.version", label: "Version Bitfocus Companion", type: "string", state: "available", readAt: "2030-01-15T12:00:00.000Z", value: "5.1.0" },
    { key: "videoproj.hours", label: "Heures", unit: "h", type: "number", state: "available", readAt: "2030-01-15T12:00:00.000Z", value: 421 },
  ]);

  const { projectRealtimeVariables } = await import("../mlc-agent/src/realtime-variables.mjs");
  const agentPayload = projectRealtimeVariables(servercomResponse.body);
  const { createHealthServer } = await import("../../MLC Centrale/src/http-server.mjs");
  const recorded = [];
  const central = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    agentEventRepository: { recordBatch: async ({ events }) => { recorded.push(...events); return { inserted: events.length }; } },
    auditLog: { append: async () => {} },
  });
  const centralResponse = await invokeCentral(central, { events: [{ eventId: EVENT_ID, type: "realtime_variables", occurredAt: "2030-01-15T12:00:00.000Z", payload: agentPayload }] });
  assert.equal(centralResponse.statusCode, 202);
  assert.deepEqual(recorded, [{ eventId: EVENT_ID, type: "realtime_variables", occurredAt: "2030-01-15T12:00:00.000Z", payload: agentPayload }]);

  const { createInfluxEventsReader } = await import("../../MLC Centrale/src/influx-events-reader.mjs");
  const persistedPayload = JSON.stringify(agentPayload).replaceAll('"', '""');
  const reader = createInfluxEventsReader({
    config: { url: "http://influxdb:8086", org: "mlc", bucket: "mlc_agent_events", token: "fixture-token" },
    fetch: async () => ({ ok: true, text: async () => `,result,table,_time,central_received_at,device_id,event_type,event_occurred_at,payload_json\n,,0,2030-01-15T12:05:00.000Z,2030-01-15T12:05:00.000Z,${DEVICE.id},realtime_variables,2030-01-15T12:00:00.000Z,"${persistedPayload}"\n` }),
  });
  const result = await reader.list({ deviceId: DEVICE.id, type: "realtime_variables", from: "2030-01-01T00:00:00.000Z", limit: 20, offset: 0 });
  assert.deepEqual(result.items[0].toolVariables, servercomResponse.body.toolVariables);
});
