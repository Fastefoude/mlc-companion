"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createKioskAccessMiddleware } = require("../src/server/kiosk-access");

function request({ path, remoteAddress, method = "GET" }) {
  return {
    path,
    method,
    socket: { remoteAddress },
  };
}

test("le kiosk local accède sans session à ses seules ressources nécessaires", () => {
  let authenticated = false;
  let nextCalled = false;
  const middleware = createKioskAccessMiddleware((_req, _res, next) => {
    authenticated = true;
    next();
  });

  middleware(request({ path: "/kiosk.html", remoteAddress: "::ffff:127.0.0.1" }), {}, () => {
    nextCalled = true;
  });

  assert.equal(authenticated, false);
  assert.equal(nextCalled, true);
});

test("le kiosk loopback accède aux assets img sans session", () => {
  let authenticated = false;
  let nextCalled = false;
  const middleware = createKioskAccessMiddleware((_req, _res, next) => {
    authenticated = true;
    next();
  });

  middleware(request({ path: "/img/fond_AD_1.png", remoteAddress: "127.0.0.1" }), {}, () => {
    nextCalled = true;
  });

  assert.equal(authenticated, false);
  assert.equal(nextCalled, true);
});

test("une ressource kiosk demandée depuis le réseau reste soumise à l'authentification", () => {
  let authenticated = false;
  let nextCalled = false;
  const middleware = createKioskAccessMiddleware((_req, _res, next) => {
    authenticated = true;
    next();
  });

  middleware(request({ path: "/project.json", remoteAddress: "192.0.2.10" }), {}, () => {
    nextCalled = true;
  });

  assert.equal(authenticated, true);
  assert.equal(nextCalled, true);
});

test("le bypass kiosk n'autorise ni API ni méthodes mutatives", () => {
  let authenticated = false;
  const middleware = createKioskAccessMiddleware((_req, _res, next) => {
    authenticated = true;
    next();
  });

  middleware(request({ path: "/manager/config", remoteAddress: "127.0.0.1" }), {}, () => {});
  assert.equal(authenticated, true);

  authenticated = false;
  middleware(request({ path: "/project.json", remoteAddress: "127.0.0.1", method: "POST" }), {}, () => {});
  assert.equal(authenticated, true);
});
