"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCredentialStore, hashPassword } = require("../lib/credential-store");

function loadPasswordStore(filePath) {
  process.env.MLC_SECURITY_CREDENTIALS_FILE = filePath;
  delete process.env.MlcSecurityLogin;
  delete process.env.MlcSecurityPasswordHash;
  const modulePath = require.resolve("../lib/password-store");
  delete require.cache[modulePath];
  return require("../lib/password-store");
}

test("un changement d'identifiant et de mot de passe est persisté sans fallback par défaut", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-auth-password-store-"));
  const filePath = path.join(directory, "credentials.json");
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    delete process.env.MLC_SECURITY_CREDENTIALS_FILE;
  });
  createCredentialStore({ filePath }).setCredentials({
    login: "admin",
    passwordHash: hashPassword("initial-secret"),
  });

  const passwordStore = loadPasswordStore(filePath);
  assert.equal(passwordStore.verifyLogin("admin"), true);
  assert.equal(passwordStore.verifyPassword("initial-secret"), true);

  passwordStore.setStoredLogin("operator");
  passwordStore.setStoredHash(passwordStore.hashPassword("replacement-secret"));

  const afterRestart = loadPasswordStore(filePath);
  assert.equal(afterRestart.verifyLogin("operator"), true);
  assert.equal(afterRestart.verifyPassword("replacement-secret"), true);
  assert.equal(afterRestart.verifyLogin("admin"), false);
  assert.equal(afterRestart.verifyPassword("initial-secret"), false);
});

test("sans fichier configuré, aucun identifiant faible n'est accepté", () => {
  delete process.env.MLC_SECURITY_CREDENTIALS_FILE;
  delete process.env.MlcSecurityLogin;
  delete process.env.MlcSecurityPasswordHash;
  const modulePath = require.resolve("../lib/password-store");
  delete require.cache[modulePath];
  const passwordStore = require("../lib/password-store");

  assert.equal(passwordStore.verifyLogin("admin"), false);
  assert.equal(passwordStore.verifyPassword("password"), false);
});
