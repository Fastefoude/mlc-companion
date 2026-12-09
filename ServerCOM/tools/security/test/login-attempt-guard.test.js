"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoginAttemptGuard } = require("../lib/login-attempt-guard");

test("le login est temporairement bloqué après cinq échecs puis se réouvre", () => {
  let now = 1_000;
  const guard = createLoginAttemptGuard({ maxAttempts: 5, windowMs: 60_000, now: () => now });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.deepEqual(guard.check("127.0.0.1"), { allowed: true, retryAfterSeconds: 0 });
    guard.recordFailure("127.0.0.1");
  }

  const blocked = guard.check("127.0.0.1");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);

  now += 60_001;
  assert.deepEqual(guard.check("127.0.0.1"), { allowed: true, retryAfterSeconds: 0 });
});

test("un login réussi remet le compteur d’échecs à zéro", () => {
  const guard = createLoginAttemptGuard({ maxAttempts: 2, windowMs: 60_000, now: () => 1_000 });
  guard.recordFailure("client");
  guard.recordSuccess("client");
  assert.deepEqual(guard.check("client"), { allowed: true, retryAfterSeconds: 0 });
});
