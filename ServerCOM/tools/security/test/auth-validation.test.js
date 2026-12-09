"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSession } = require("../../auth/lib/session-store");
const { createSecurityApp } = require("../server");

async function start(app, t) {
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("Security valide une session pour les autres tools via Authorization Bearer", async (t) => {
  const baseUrl = await start(createSecurityApp(), t);
  const token = createSession("operator");

  const response = await fetch(`${baseUrl}/api/auth/validate`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, username: "operator" });
});

test("Security refuse une validation de session sans token", async (t) => {
  const baseUrl = await start(createSecurityApp(), t);

  const response = await fetch(`${baseUrl}/api/auth/validate`);

  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, "AUTH_REQUIRED");
});
