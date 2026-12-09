"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const HASH_PREFIX = "scrypt";
const LOGIN = /^[^\u0000-\u001f\u007f]{1,64}$/;

function hashPassword(plainPassword) {
  if (typeof plainPassword !== "string" || plainPassword.length < 12) {
    throw new Error("Mot de passe invalide");
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(plainPassword, salt, 32);
  return [HASH_PREFIX, salt.toString("base64url"), derived.toString("base64url")].join("$");
}

function isValidPasswordHash(storedHash) {
  if (typeof storedHash !== "string") return false;
  const [prefix, saltValue, hashValue, extra] = storedHash.split("$");
  if (prefix !== HASH_PREFIX || !saltValue || !hashValue || extra !== undefined) return false;
  try {
    return Buffer.from(saltValue, "base64url").length === 16 && Buffer.from(hashValue, "base64url").length === 32;
  } catch (_error) {
    return false;
  }
}

function verifyPasswordHash(plainPassword, storedHash) {
  if (typeof plainPassword !== "string" || !isValidPasswordHash(storedHash)) return false;
  const [, saltValue, hashValue] = storedHash.split("$");
  try {
    const expected = Buffer.from(hashValue, "base64url");
    const actual = crypto.scryptSync(plainPassword, Buffer.from(saltValue, "base64url"), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (_error) {
    return false;
  }
}

function validateCredentials(credentials) {
  if (!credentials || typeof credentials !== "object" || !LOGIN.test(credentials.login) || !isValidPasswordHash(credentials.passwordHash)) {
    throw new Error("Fichier d’identifiants invalide");
  }
  return { version: 1, login: credentials.login, passwordHash: credentials.passwordHash };
}

function createCredentialStore({ filePath }) {
  function read() {
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
      return validateCredentials(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch (_error) {
      return null;
    }
  }

  function write(credentials) {
    if (!filePath) throw new Error("Stockage des identifiants non configuré");
    const value = validateCredentials(credentials);
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temporaryPath, filePath);
    fs.chmodSync(filePath, 0o600);
  }

  return {
    isConfigured: () => read() !== null,
    getCredentials: read,
    verifyLogin: (login) => {
      const credentials = read();
      const candidate = Buffer.from(String(login));
      const expected = credentials && Buffer.from(credentials.login);
      return Boolean(expected && candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected));
    },
    verifyPassword: (password) => {
      const credentials = read();
      return Boolean(credentials && verifyPasswordHash(password, credentials.passwordHash));
    },
    setCredentials: write,
    updateLogin: (login) => {
      const credentials = read();
      if (!credentials) throw new Error("Identifiants non initialisés");
      write({ ...credentials, login });
    },
    updatePasswordHash: (passwordHash) => {
      const credentials = read();
      if (!credentials) throw new Error("Identifiants non initialisés");
      write({ ...credentials, passwordHash });
    },
  };
}

module.exports = { createCredentialStore, hashPassword, verifyPasswordHash };
