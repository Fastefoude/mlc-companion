"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createCredentialStore } = require("../lib/credential-store");

const initializer = path.join(__dirname, "..", "scripts", "initialize-credentials.js");

test("l'initialiseur crée un stockage authentifiable depuis un mot de passe stdin", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-auth-init-"));
  const filePath = path.join(directory, "credentials.json");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const result = spawnSync("node", [initializer, "--login", "operator", "--password-stdin"], {
    input: "initial-secret\n",
    encoding: "utf8",
    env: { ...process.env, MLC_SECURITY_CREDENTIALS_FILE: filePath },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(createCredentialStore({ filePath }).verifyLogin("operator"), true);
  assert.equal(createCredentialStore({ filePath }).verifyPassword("initial-secret"), true);
  assert.doesNotMatch(result.stdout, /initial-secret/);
});
