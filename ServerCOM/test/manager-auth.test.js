"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/server/createApp");

test("Manager ServerCOM refuse les réglages sans authentification", async (t) => {
  const baseDir = process.cwd();
  const app = createApp(baseDir, {
    config: {},
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } }),
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/manager/config`);

  assert.equal(response.status, 401);
});

test("GET /api/ready reste public et retourne un contrat minimal", async (t) => {
  const app = createApp(process.cwd(), {
    config: {},
    authMiddleware: (_req, res) => res.status(401).json({ ok: false }),
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ready`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "servercom" });
});
