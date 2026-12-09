"use strict";

const crypto = require("node:crypto");

const TTL_SECONDS = 3600; // 1 heure
const sessions = new Map();

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createSession(username) {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const now = Date.now();

  sessions.set(tokenHash, {
    username,
    createdAt: now,
    expiresAt: now + TTL_SECONDS * 1000,
  });

  return token;
}

function validateSession(token) {
  const tokenHash = hashToken(token);
  const session = sessions.get(tokenHash);

  if (!session) {
    return { valid: false };
  }

  if (Date.now() > session.expiresAt) {
    sessions.delete(tokenHash);
    return { valid: false, reason: "expired" };
  }

  return { valid: true, username: session.username };
}

function revokeSession(token) {
  const tokenHash = hashToken(token);
  sessions.delete(tokenHash);
}

function revokeAllSessions() {
  sessions.clear();
}

// Pas de setInterval - évite les blocages en tests

module.exports = {
  createSession,
  validateSession,
  revokeSession,
  revokeAllSessions,
  TTL_SECONDS,
};