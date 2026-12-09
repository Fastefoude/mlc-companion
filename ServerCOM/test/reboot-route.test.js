"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { registerRebootRoute } = require("../src/server/reboot-route");

async function startApp(rebootClient) {
  const app = express();
  app.use(express.json());
  registerRebootRoute(app, rebootClient);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("POST reboot exige une confirmation explicite", async (t) => {
  const { server, url } = await startApp({ requestReboot: async () => ({ ok: true, accepted: true }) });
  t.after(() => server.close());
  const response = await fetch(`${url}/manager/reboot-pi`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "REBOOT_CONFIRMATION_REQUIRED");
});

test("POST reboot renvoie 202 uniquement après acceptation du helper", async (t) => {
  let calls = 0;
  const { server, url } = await startApp({ requestReboot: async () => { calls += 1; return { ok: true, accepted: true }; } });
  t.after(() => server.close());
  const response = await fetch(`${url}/manager/reboot-pi`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"confirmed":true}' });
  const body = await response.json();
  assert.equal(response.status, 202);
  assert.equal(calls, 1);
  assert.equal(body.reboot.accepted, true);
  assert.equal(body.reboot.expectedDisconnect, true);
});
