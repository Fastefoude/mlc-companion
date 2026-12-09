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

test("Module Manager refuse la liste des modules sans authentification", async (t) => {
  const app = createApp({
    listProvider: async () => ({ ok: true, modules: [] }),
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } }),
  });
  const baseUrl = await start(app, t);

  const response = await fetch(`${baseUrl}/api/modules`);

  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, "AUTH_REQUIRED");
});
