"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../app");

async function start(app, t) {
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("Network Manager refuse son statut API sans authentification", async (t) => {
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    authMiddleware: (req, res, next) => {
      if (req.headers.authorization === "Bearer accepted") return next();
      return res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } });
    },
  });
  const baseUrl = await start(app, t);

  const denied = await fetch(`${baseUrl}/api/network/status`);
  assert.equal(denied.status, 401);

  const allowed = await fetch(`${baseUrl}/api/network/status`, {
    headers: { Authorization: "Bearer accepted" },
  });
  assert.equal(allowed.status, 200);
});

test("Network Manager réserve le statut interne à Security sur loopback", async (t) => {
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } }),
  });
  const baseUrl = await start(app, t);

  const response = await fetch(`${baseUrl}/api/network/status`, {
    headers: { "X-MLC-Internal-Caller": "security-interface-provider" },
  });

  assert.equal(response.status, 200);
});
