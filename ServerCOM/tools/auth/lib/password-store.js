"use strict";

const { createCredentialStore, hashPassword } = require("./credential-store");

const credentialStore = createCredentialStore({
  filePath: process.env.MLC_SECURITY_CREDENTIALS_FILE || null,
});

function verifyPassword(plainPassword) {
  return credentialStore.verifyPassword(plainPassword);
}

function verifyLogin(plainLogin) {
  return credentialStore.verifyLogin(plainLogin);
}

function setStoredHash(newHash) {
  credentialStore.updatePasswordHash(newHash);
}

function setStoredLogin(newLogin) {
  credentialStore.updateLogin(newLogin);
}

function isCredentialStoreConfigured() {
  return credentialStore.isConfigured();
}

module.exports = {
  verifyPassword,
  verifyLogin,
  setStoredHash,
  setStoredLogin,
  hashPassword,
  isCredentialStoreConfigured,
};
