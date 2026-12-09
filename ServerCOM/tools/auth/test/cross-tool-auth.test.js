"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSession } = require("../lib/session-store");
const { createSecuritySessionValidator, createSecurityAuthMiddleware } = require("../lib/security-auth");
const { createSecurityApp } = require("../../security/server");
const { createApp: createNetworkApp } = require("../../net-config-api/app");

async function start(app, t) {
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("une session Security autorise un autre processus ServerCOM", async (t) => {
  const security = await start(createSecurityApp(), t);
  const validateToken = createSecuritySessionValidator({
    validationUrl: `${security.baseUrl}/api/auth/validate`,
  });
  const network = await start(createNetworkApp({
    statusProvider: async () => ({ ok: true, source: "network" }),
    authMiddleware: createSecurityAuthMiddleware({ validateToken }),
  }), t);
  const token = createSession("operator");

  const response = await fetch(`${network.baseUrl}/api/network/status`, {
    headers: { Cookie: `MlcAuthToken=${token}` },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, source: "network" });
});
