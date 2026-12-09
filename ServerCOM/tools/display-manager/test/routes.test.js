"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../app");

test("GET /api/display/status retourne le contrat display consolidé fourni", async (t) => {
  const expected = {
    ok: true,
    display: {
      outputName: "DSI-1",
      detectedOutputs: ["DSI-1"],
      rotation: 270,
      rotationSource: "autostart",
      sleep: {
        enabled: true,
        timeoutSeconds: 300,
        timeoutMinutes: 5,
        resumeRestoresTransform: true,
        source: "autostart",
      },
    },
    warnings: [],
  };

  const app = createApp({ statusProvider: async () => expected });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/display/status`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, expected);
});

test("GET /api/display/status signale que le kiosk n'est pas encore initialisé", async (t) => {
  const error = new Error("Fichier autostart kiosk introuvable");
  error.code = "DISPLAY_CONFIG_NOT_READY";
  const app = createApp({ statusProvider: async () => { throw error; } });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/display/status`);
  const body = await response.json();

  assert.equal(response.status, 409);
  assert.equal(body.error.code, "DISPLAY_CONFIG_NOT_READY");
});

test("POST /api/display/rotation délègue au provider de rotation", async (t) => {
  let received = null;
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    rotationProvider: async (payload) => {
      received = payload;
      return {
        ok: true,
        applied: false,
        requiresKioskRestart: true,
        display: { outputName: "DSI-1", rotation: payload.rotation, sleep: { enabled: true, timeoutMinutes: 5 } },
      };
    },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/display/rotation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rotation: 180 }),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(received, { rotation: 180 });
  assert.equal(body.display.rotation, 180);
  assert.equal(body.requiresKioskRestart, true);
});

test("POST /api/display/sleep délègue au provider de veille", async (t) => {
  let received = null;
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    sleepProvider: async (payload) => {
      received = payload;
      return {
        ok: true,
        applied: false,
        requiresKioskRestart: true,
        display: {
          outputName: "DSI-1",
          rotation: 270,
          sleep: { enabled: payload.enabled, timeoutMinutes: payload.timeoutMinutes ?? null },
        },
      };
    },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/display/sleep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true, timeoutMinutes: 10 }),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(received, { enabled: true, timeoutMinutes: 10 });
  assert.equal(body.display.sleep.timeoutMinutes, 10);
});
