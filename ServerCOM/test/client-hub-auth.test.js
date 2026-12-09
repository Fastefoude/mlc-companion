"use strict";

const http = require("node:http");
const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { createClientHub } = require("../src/ws/clientHub");

test("WebSocket Manager refuse une connexion sans session", async (t) => {
  const server = http.createServer();
  createClientHub({
    server,
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    validateToken: async () => ({ valid: false }),
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  await new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
    client.on("unexpected-response", (_request, response) => {
      assert.equal(response.statusCode, 401);
      resolve();
    });
    client.on("error", reject);
  });
});

test("WebSocket Manager accepte le cookie d'une session validée", async (t) => {
  const server = http.createServer();
  let receivedToken;
  createClientHub({
    server,
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    validateToken: async (token) => {
      receivedToken = token;
      return { valid: true, username: "operator" };
    },
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`, {
    headers: { Cookie: "MlcAuthToken=validated-session" },
  });
  t.after(() => client.close());
  await new Promise((resolve, reject) => {
    client.on("open", resolve);
    client.on("error", reject);
  });

  assert.equal(receivedToken, "validated-session");
});

test("le hub unique accepte Manager authentifié et kiosk loopback", async (t) => {
  const server = http.createServer();
  createClientHub({
    server,
    path: "/ws",
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    validateToken: async (token) => token === "validated-session"
      ? { valid: true, username: "operator" }
      : { valid: false },
    allowLoopbackWithoutToken: true,
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const manager = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`, {
    headers: { Cookie: "MlcAuthToken=validated-session" },
  });
  const kiosk = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
  t.after(() => manager.close());
  t.after(() => kiosk.close());
  await Promise.all([manager, kiosk].map((client) => new Promise((resolve, reject) => {
    client.on("open", resolve);
    client.on("error", reject);
  })));
});

test("WebSocket kiosk local fonctionne sans session sur le hub unique", async (t) => {
  const server = http.createServer();
  createClientHub({
    server,
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    validateToken: async () => ({ valid: false }),
    allowLoopbackWithoutToken: true,
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  await new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
    client.on("open", () => {
      client.close();
      resolve();
    });
    client.on("unexpected-response", (_request, response) => reject(new Error(`HTTP ${response.statusCode}`)));
    client.on("error", reject);
  });
});

test("WebSocket kiosk local transmet les appuis vers Satellite", async (t) => {
  const server = http.createServer();
  let resolvePress;
  const pressed = new Promise((resolve) => { resolvePress = resolve; });
  createClientHub({
    server,
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    validateToken: async () => ({ valid: false }),
    allowLoopbackWithoutToken: true,
    onPress: resolvePress,
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
  t.after(() => client.close());
  await new Promise((resolve, reject) => {
    client.on("open", resolve);
    client.on("error", reject);
  });
  client.send(JSON.stringify({ type: "press", key: 7 }));

  assert.equal(await pressed, 7);
});

test("WebSocket ignore les touches non entières ou hors plage", async (t) => {
  const server = http.createServer();
  const received = [];
  createClientHub({
    server,
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    allowLoopbackWithoutToken: true,
    onPress: (key) => received.push(key),
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
  t.after(() => client.close());
  await new Promise((resolve, reject) => {
    client.on("open", resolve);
    client.on("error", reject);
  });
  for (const key of [-1, 1.5, 4096, "7"]) {
    client.send(JSON.stringify({ type: "press", key }));
  }
  client.send(JSON.stringify({ type: "press", key: 7 }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(received, [7]);
});

test("WebSocket ferme une charge entrante supérieure à 64 Kio", { timeout: 1500 }, async (t) => {
  const server = http.createServer();
  createClientHub({
    server,
    state: { satelliteStatus: {}, lastKeyStates: new Map() },
    allowLoopbackWithoutToken: true,
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
  await new Promise((resolve, reject) => {
    client.on("open", resolve);
    client.on("error", reject);
  });
  const closed = new Promise((resolve) => client.once("close", resolve));
  client.send(JSON.stringify({ type: "press", key: 7, padding: "x".repeat(70 * 1024) }));
  assert.equal(await closed, 1009);
});
