"use strict";

const { createCredentialStore, hashPassword } = require("../lib/credential-store");

function usage() {
  process.stderr.write("Usage: node initialize-credentials.js --login <identifiant> --password-stdin\n");
}

function main(argv) {
  const loginIndex = argv.indexOf("--login");
  const usesPasswordStdin = argv.includes("--password-stdin");
  const login = loginIndex >= 0 ? argv[loginIndex + 1] : null;
  if (argv.length !== 3 || loginIndex !== 0 || !login || !usesPasswordStdin) {
    usage();
    return 2;
  }
  if (!process.env.MLC_SECURITY_CREDENTIALS_FILE) {
    process.stderr.write("MLC_SECURITY_CREDENTIALS_FILE est requis\n");
    return 2;
  }

  const password = require("node:fs").readFileSync(0, "utf8").replace(/\r?\n$/, "");
  try {
    createCredentialStore({ filePath: process.env.MLC_SECURITY_CREDENTIALS_FILE }).setCredentials({
      login,
      passwordHash: hashPassword(password),
    });
    process.stdout.write("Identifiants Security initialisés.\n");
    return 0;
  } catch (error) {
    process.stderr.write(`Initialisation refusée : ${error.message}\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
