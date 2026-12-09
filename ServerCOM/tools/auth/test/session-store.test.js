"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createSession,
  validateSession,
  revokeAllSessions,
} = require("../lib/session-store");

test("revokeAllSessions invalide toutes les sessions actives", () => {
  const first = createSession("operator");
  const second = createSession("operator");
  assert.equal(validateSession(first).valid, true);
  assert.equal(validateSession(second).valid, true);

  revokeAllSessions();

  assert.equal(validateSession(first).valid, false);
  assert.equal(validateSession(second).valid, false);
});
