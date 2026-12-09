"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/server/createApp");

test("le Manager relaie la connexion Security depuis le port 3000", async (t) => {
  let receivedCredentials = null;
  const app = createApp(process.cwd(), {
    config: {},
    authLoginClient: async (credentials) => {
      receivedCredentials = credentials;
      return {
        status: 200,
        body: { ok: true, username: "operator" },
        cookies: ["MlcAuthToken=session-token; HttpOnly; Path=/"],
      };
    },
    authMiddleware: (_req, res) => res.status(401).json({ ok: false }),
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "operator", password: "not-a-secret" }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(receivedCredentials, { username: "operator", password: "not-a-secret" });
  assert.deepEqual(await response.json(), { ok: true, username: "operator" });
  assert.match(response.headers.get("set-cookie"), /^MlcAuthToken=/);
});
