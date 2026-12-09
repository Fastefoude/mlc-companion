"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createCredentialStore, hashPassword } = require("../lib/credential-store");

function temporaryCredentialsPath(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-auth-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "credentials.json");
}

test("credentialStore persiste les identifiants et les relit après recréation", (t) => {
  const filePath = temporaryCredentialsPath(t);
  const firstStore = createCredentialStore({ filePath });

  firstStore.setCredentials({ login: "operator", passwordHash: hashPassword("initial-secret") });

  const secondStore = createCredentialStore({ filePath });
  assert.equal(secondStore.verifyLogin("operator"), true);
  assert.equal(secondStore.verifyPassword("initial-secret"), true);
  assert.equal(secondStore.verifyPassword("wrong-secret"), false);
  assert.equal(secondStore.verifyLogin("admin"), false);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  }
});

test("credentialStore refuse l'authentification sans fichier configuré", () => {
  const store = createCredentialStore({ filePath: null });

  assert.equal(store.isConfigured(), false);
  assert.equal(store.verifyLogin("admin"), false);
  assert.equal(store.verifyPassword("password"), false);
});

test("credentialStore refuse un hash de mot de passe malformé", (t) => {
  const filePath = temporaryCredentialsPath(t);
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, login: "operator", passwordHash: "scrypt$invalid" }));
  const store = createCredentialStore({ filePath });

  assert.equal(store.isConfigured(), false);
  assert.equal(store.verifyLogin("operator"), false);
});
