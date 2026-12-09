"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { registerRebootRoute } = require("../src/server/reboot-route");
const { createRebootGuard } = require("../src/restart/reboot-guard");
const { createRestartStore, defaultState } = require("../src/restart/store");
const { createRestartScheduler } = require("../src/restart/scheduler");
const { validateRestartSchedule } = require("../src/restart/schedule");

function fakeApp() {
  const routes = new Map();
  return {
    post(route, handler) { routes.set(route, handler); },
    handler: (route) => routes.get(route),
  };
}

function fakeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function register(client) {
  const app = fakeApp();
  registerRebootRoute(app, client);
  return app.handler("/manager/reboot-pi");
}

test("la route reboot refuse un body non confirmé sans appeler la voie privilégiée", async () => {
  let calls = 0;
  const handler = register({ requestReboot: async () => { calls += 1; return { ok: true, accepted: true }; } });
  const response = fakeResponse();
  await handler({ body: {} }, response);
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.error.code, "REBOOT_CONFIRMATION_REQUIRED");
  assert.equal(calls, 0);
});

test("la route reboot réussit avec un body confirmé et un client compatible", async () => {
  let calls = 0;
  const handler = register({ requestReboot: async () => { calls += 1; return { ok: true, accepted: true }; } });
  const response = fakeResponse();
  await handler({ body: { confirmed: true } }, response);
  assert.equal(response.statusCode, 202);
  assert.equal(response.body.reboot.accepted, true);
  assert.equal(calls, 1);
});

test("deux requêtes reboot concurrentes partagent la même garde et une seule atteint le helper", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const guard = createRebootGuard({
    requestReboot: async () => { calls += 1; return pending; },
  });
  const handler = register(guard);

  const firstResponse = fakeResponse();
  const first = handler({ body: { confirmed: true } }, firstResponse);
  const secondResponse = fakeResponse();
  await handler({ body: { confirmed: true } }, secondResponse);

  assert.equal(secondResponse.statusCode, 409);
  assert.equal(secondResponse.body.error.code, "REBOOT_MUTATION_IN_PROGRESS");
  assert.equal(calls, 1);

  release({ ok: true, accepted: true });
  await first;
  assert.equal(firstResponse.statusCode, 202);
  assert.equal(calls, 1);
});

test("un déclenchement planifié pendant un reboot manuel en vol est refusé sans second appel", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-restart-shared-guard-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "restart-schedule.json");
  const store = createRestartStore({ filePath });
  store.save({
    schedule: validateRestartSchedule({
      enabled: true, frequency: "daily", time: "03:00", timeZone: "Europe/Paris",
    }),
    state: { ...defaultState(), lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });

  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const guard = createRebootGuard({
    requestReboot: async () => { calls += 1; return pending; },
  });
  const handler = register(guard);
  const routeResponse = fakeResponse();
  const routeCall = handler({ body: { confirmed: true } }, routeResponse);

  const scheduler = createRestartScheduler({
    store,
    guard,
    bootIdentity: { read: () => "11111111-1111-4111-8111-111111111111" },
    deviceId: "panel:internalCOM",
    activation: true,
    ttlMs: 60_000,
    now: () => new Date("2026-12-08T02:00:05.000Z"),
    logger: { error() {} },
  });

  const result = await scheduler.tick();
  assert.equal(result.fired, false);
  assert.equal(result.code, "REBOOT_MUTATION_IN_PROGRESS");
  assert.equal(calls, 1);

  release({ ok: true, accepted: true });
  await routeCall;
  assert.equal(routeResponse.statusCode, 202);
  assert.equal(calls, 1);
});
