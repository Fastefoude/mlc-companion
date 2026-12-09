"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSecurityLoginClient } = require("../src/server/security-login-client");
const { resolveLoginClientKey } = require("../tools/security/server");

test("le proxy de login transmet l’adresse client au service Security", async () => {
  let request;
  const login = createSecurityLoginClient({
    fetchFn: async (_url, options) => {
      request = options;
      return {
        status: 401,
        headers: { getSetCookie: () => [] },
        json: async () => ({ ok: false }),
      };
    },
  });

  await login({ username: "x", password: "y" }, { clientIp: "192.0.2.15" });
  assert.equal(request.headers["X-MLC-Client-IP"], "192.0.2.15");
});

test("Security ne fait confiance à l’adresse relayée que depuis loopback", () => {
  assert.equal(resolveLoginClientKey({
    ip: "127.0.0.1",
    socket: { remoteAddress: "127.0.0.1" },
    headers: { "x-mlc-client-ip": "192.0.2.15" },
  }), "192.0.2.15");

  assert.equal(resolveLoginClientKey({
    ip: "198.51.100.8",
    socket: { remoteAddress: "198.51.100.8" },
    headers: { "x-mlc-client-ip": "192.0.2.15" },
  }), "198.51.100.8");
});
