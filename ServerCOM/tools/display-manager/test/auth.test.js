"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../app");

test("Display Manager applique le middleware d'authentification", async (t) => {
  const app = createApp({
    statusProvider: async () => ({ ok: true }),
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } }),
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/display/status`);

  assert.equal(response.status, 401);
});
