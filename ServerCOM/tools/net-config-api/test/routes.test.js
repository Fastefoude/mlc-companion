"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../app");

test("GET /api/network/status retourne le contrat réseau consolidé fourni", async (t) => {
  const expected = {
    ok: true,
    hostname: "MLCompanion",
    wired: { mappingState: "resolved" },
    wifiLocal: { state: "ON" },
  };
  const app = createApp({ statusProvider: async () => expected });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/network/status`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, expected);
});

test("les anciennes routes de mutation sont désactivées tant que le helper privilégié n'est pas disponible", async (t) => {
  const app = createApp({ statusProvider: async () => ({ ok: true }) });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/network/wired/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ifname: "eth0", mode: "dhcp" }),
  });
  const body = await response.json();

  assert.equal(response.status, 501);
  assert.equal(body.error.code, "MUTATIONS_NOT_AVAILABLE");
});

test("POST Wi-Fi enable et disable délèguent au provider d'action", async (t) => {
  const actions = [];
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    wifiActionProvider: async (action) => {
      actions.push(action);
      return { ok: true, action, status: { state: action === "wifi-enable" ? "ON" : "OFF" } };
    },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();

  for (const [endpoint, action] of [
    ["enable", "wifi-enable"],
    ["disable", "wifi-disable"],
  ]) {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/network/wifi-local/${endpoint}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.action, action);
  }

  assert.deepEqual(actions, ["wifi-enable", "wifi-disable"]);
});

test("POST Wi-Fi config délègue la configuration validée", async (t) => {
  let received;
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    wifiConfigProvider: async (payload) => {
      received = payload;
      return { ok: true, action: "wifi-config", status: { wifiLocal: { state: "ON" } } };
    },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  const payload = {
    ssid: "MON_WIFI_CACHE",
    hidden: true,
    passphrase: "secret123",
    channel: 7,
    country: "FR",
    apAddress: "10.0.0.1/24",
    dhcp: { start: "10.0.0.50", end: "10.0.0.60", lease: "12h" },
    clientDns: ["8.8.8.8"],
  };

  const response = await fetch(`http://127.0.0.1:${port}/api/network/wifi-local/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.action, "wifi-config");
  assert.deepEqual(received, payload);
});

test("POST wired config délègue la configuration par rôle", async (t) => {
  let received;
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    wiredConfigProvider: async (payload) => {
      received = payload;
      return { ok: true, action: "wired-config", role: payload.role };
    },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  const payload = {
    role: "controlLan",
    mode: "static",
    address: "192.168.50.10/24",
    gateway: null,
    dns: [],
  };

  const response = await fetch(`http://127.0.0.1:${port}/api/network/wired/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.action, "wired-config");
  assert.deepEqual(received, payload);
});
