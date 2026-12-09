"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSecurityAuthMiddleware } = require("../lib/security-auth");

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("le middleware partagé refuse un tool sans cookie Security", async () => {
  const middleware = createSecurityAuthMiddleware({
    validateToken: async () => ({ valid: true, username: "operator" }),
  });
  const response = responseRecorder();
  let nextCalled = false;

  await middleware({ headers: {}, path: "/api/network/wifi-local/enable", method: "POST" }, response, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(response.statusCode, 401);
  assert.equal(response.body.error.code, "AUTH_REQUIRED");
});

test("le middleware partagé valide le cookie émis par Security", async () => {
  let receivedToken = null;
  const middleware = createSecurityAuthMiddleware({
    validateToken: async (token) => {
      receivedToken = token;
      return { valid: true, username: "operator" };
    },
  });
  const request = {
    headers: { cookie: "MlcAuthToken=session-token" },
    path: "/api/modules/import",
    method: "POST",
  };
  const response = responseRecorder();

  await middleware(request, response, () => {});

  assert.equal(receivedToken, "session-token");
  assert.deepEqual(request.auth, { username: "operator" });
  assert.equal(response.body, null);
});

test("le navigateur non authentifié est redirigé vers le login Manager", async () => {
  const middleware = createSecurityAuthMiddleware({
    loginPath: "/login",
    validateToken: async () => ({ valid: false }),
  });
  const response = {
    statusCode: 200,
    location: null,
    redirect(code, location) {
      this.statusCode = code;
      this.location = location;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json() {},
  };

  await middleware({
    headers: { accept: "text/html" },
    originalUrl: "/editor?project=1",
    method: "GET",
  }, response, () => {});

  assert.equal(response.statusCode, 302);
  assert.equal(response.location, "/login?returnTo=%2Feditor%3Fproject%3D1");
});

test("le navigateur avec une session invalide efface le cookie puis retourne au login", async () => {
  const middleware = createSecurityAuthMiddleware({
    loginPath: "/login",
    validateToken: async () => ({ valid: false }),
  });
  const response = {
    statusCode: 200,
    location: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    redirect(code, location) {
      this.statusCode = code;
      this.location = location;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json() {},
  };

  await middleware({
    headers: { accept: "text/html", cookie: "MlcAuthToken=stale-token" },
    originalUrl: "/",
    method: "GET",
  }, response, () => {});

  assert.equal(response.statusCode, 302);
  assert.equal(response.location, "/login?returnTo=%2F");
  assert.match(response.headers["Set-Cookie"][0], /MlcAuthToken=;.*Max-Age=0/);
});
