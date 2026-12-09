"use strict";

function createLoginAttemptGuard({ maxAttempts = 5, windowMs = 60_000, now = Date.now } = {}) {
  const attempts = new Map();

  function check(key) {
    const current = now();
    const entry = attempts.get(key);
    if (!entry || current - entry.startedAt >= windowMs) {
      if (entry) attempts.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (entry.count < maxAttempts) return { allowed: true, retryAfterSeconds: 0 };
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.startedAt + windowMs - current) / 1000)),
    };
  }

  function recordFailure(key) {
    const current = now();
    const entry = attempts.get(key);
    if (!entry || current - entry.startedAt >= windowMs) {
      attempts.set(key, { count: 1, startedAt: current });
      return;
    }
    entry.count += 1;
  }

  function recordSuccess(key) {
    attempts.delete(key);
  }

  return { check, recordFailure, recordSuccess };
}

module.exports = { createLoginAttemptGuard };
