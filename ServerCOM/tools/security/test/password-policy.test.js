"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCredentialStore, hashPassword } = require("../../auth/lib/credential-store");

test("le changement de mot de passe refuse une valeur inférieure à douze caractères", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-security-password-policy-"));
  const filePath = path.join(directory, "credentials.json");
  const previous = { nodeEnv: process.env.NODE_ENV, credentialsFile: process.env.MLC_SECURITY_CREDENTIALS_FILE };
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.credentialsFile === undefined) delete process.env.MLC_SECURITY_CREDENTIALS_FILE;
    else process.env.MLC_SECURITY_CREDENTIALS_FILE = previous.credentialsFile;
  });
  createCredentialStore({ filePath }).setCredentials({ login: "operator", passwordHash: hashPassword("initial-secret") });
  process.env.NODE_ENV = "test";
  process.env.MLC_SECURITY_CREDENTIALS_FILE = filePath;
  delete require.cache[require.resolve("../../auth/lib/password-store")];
  delete require.cache[require.resolve("../server")];
  const { createSecurityApp } = require("../server");
  const server = createSecurityApp({ firewallClient: {} }).listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/change-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword: "initial-secret", newPassword: "short", confirmPassword: "short" }),
  });

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "PASSWORD_TOO_SHORT");
});
