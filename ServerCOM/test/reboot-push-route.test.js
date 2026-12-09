"use strict";

// Route push reboot de ServerCOM : protégée par le jeton ServerCOM↔Centrale.

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { registerRebootPushRoute, bearerToken } = require("../src/server/reboot-push-route");

const TOKEN = "a".repeat(64);

async function startApp({ verifyToken, rebootTarget }) {
  const app = express();
  app.use(express.json());
  registerRebootPushRoute(app, { verifyToken, rebootTarget });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function push(url, authorization) {
  return fetch(`${url}/api/reboot`, {
    method: "POST",
    headers: authorization ? { Authorization: authorization } : {},
  });
}

test("bearerToken n'accepte qu'un Bearer hex 64 exact", () => {
  assert.equal(bearerToken(`Bearer ${TOKEN}`), TOKEN);
  assert.equal(bearerToken(`bearer ${TOKEN}`), null);
  assert.equal(bearerToken("Bearer court"), null);
  assert.equal(bearerToken(undefined), null);
});

test("sans jeton, la route répond 401 et ne déclenche aucun reboot", async (t) => {
  let calls = 0;
  const { server, url } = await startApp({
    verifyToken: async () => true,
    rebootTarget: { run: async () => { calls += 1; return { ok: true, accepted: true }; } },
  });
  t.after(() => server.close());
  const response = await push(url);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, "REBOOT_TOKEN_REQUIRED");
  assert.equal(calls, 0);
});

test("un mauvais jeton répond 401 et ne déclenche aucun reboot", async (t) => {
  let calls = 0;
  const { server, url } = await startApp({
    verifyToken: async () => false,
    rebootTarget: { run: async () => { calls += 1; return { ok: true, accepted: true }; } },
  });
  t.after(() => server.close());
  const response = await push(url, `Bearer ${TOKEN}`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, "REBOOT_TOKEN_INVALID");
  assert.equal(calls, 0);
});

test("un jeton valide déclenche le reboot et répond 202", async (t) => {
  let calls = 0;
  const { server, url } = await startApp({
    verifyToken: async (token) => token === TOKEN,
    rebootTarget: { run: async () => { calls += 1; return { ok: true, accepted: true }; } },
  });
  t.after(() => server.close());
  const response = await push(url, `Bearer ${TOKEN}`);
  const body = await response.json();
  assert.equal(response.status, 202);
  assert.equal(body.ok, true);
  assert.equal(body.accepted, true);
  assert.equal(calls, 1);
});

test("une vérification indisponible répond 503 sans reboot", async (t) => {
  let calls = 0;
  const { server, url } = await startApp({
    verifyToken: async () => { const error = new Error("absent"); error.code = "MLC_REBOOT_TOKEN_UNAVAILABLE"; throw error; },
    rebootTarget: { run: async () => { calls += 1; return { ok: true, accepted: true }; } },
  });
  t.after(() => server.close());
  const response = await push(url, `Bearer ${TOKEN}`);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "REBOOT_TOKEN_UNAVAILABLE");
  assert.equal(calls, 0);
});
