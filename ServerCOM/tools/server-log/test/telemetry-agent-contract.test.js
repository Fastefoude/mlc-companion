"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createTelemetryStatusResponse } = require("../lib/telemetry-status-api");

const IDENTITY = Object.freeze({
  privateKeyPem: "-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----\n",
  clientCertificatePem: "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n",
  caCertificatePem: "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n",
});

function fakeRequest({ statusCode = 200, body = "", contentType = "application/json" } = {}) {
  const calls = [];
  const writes = [];
  const request = (options, onResponse) => {
    calls.push(options);
    const response = {
      statusCode,
      headers: { "content-type": contentType },
      on(event, handler) {
        if (event === "data" && body) handler(Buffer.from(body));
        return response;
      },
      once(event, handler) {
        if (event === "end") queueMicrotask(handler);
        return response;
      },
    };
    queueMicrotask(() => onResponse(response));
    return {
      once() { return this; },
      write(chunk) { writes.push(String(chunk)); },
      end() {},
      destroy() {},
    };
  };
  return { calls, writes, request };
}

test("le contrat produit est accepté puis transmis sans transformation par mlc-agent factice", async () => {
  const { createServerComTelemetryClient } = await import("../../../mlc-agent/src/telemetry-client.mjs");
  const telemetry = createTelemetryStatusResponse({
    collectedAt: "2030-01-15T12:00:00.000Z",
    host: { hostname: "companion-01" },
    services: { companion: { active: true } },
    cpu: { percentUsed: 10 },
    memory: { percentUsed: 20, availableKb: 1024 },
    temperature: { celsius: 40, status: "ok" },
    disk: { percentUsed: 30 },
    uptime: { seconds: 60 },
  });
  const local = fakeRequest({ body: JSON.stringify(telemetry) });
  const central = fakeRequest({ statusCode: 202, body: "" });
  const client = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: local.request,
    request: central.request,
  });

  assert.deepEqual(
    await client.publish({ configuration: { central: { baseUrl: "https://central.invalid" } } }),
    { accepted: true }
  );
  assert.equal(local.calls.length, 1);
  assert.equal(central.calls.length, 1);
  assert.equal(central.calls[0].rejectUnauthorized, true);
  assert.equal(central.calls[0].minVersion, "TLSv1.3");
  assert.deepEqual(JSON.parse(central.writes[0]), telemetry);
});
