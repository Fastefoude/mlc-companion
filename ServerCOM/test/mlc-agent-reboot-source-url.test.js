"use strict";

// Le helper privilégié compose lui-même l'origine reboot remontée à la
// Centrale : IP source de la route vers central.baseUrl + port ServerCOM fourni
// à l'installation. L'URL du formulaire n'est plus qu'un repli.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createMlcAgentConfigPrivilegedHelper,
  REBOOT_TOKEN_PATH,
} = require("../tools/mlc-agent-manager/privileged-helper");

const TOKEN = "b".repeat(43);
const CA = "-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n";
const CODE = `mlc1.${Buffer.from(JSON.stringify({
  v: 1, u: "https://mlc-central.example.invalid", t: TOKEN, c: CA,
})).toString("base64url")}`;

function memoryFilesystem() {
  const files = new Map();
  return {
    files,
    lstatSync(path) {
      if (path !== "/var/lib/mlc-agent") throw new Error("ENOENT");
      return { isDirectory: () => true, isSymbolicLink: () => false };
    },
    existsSync() { return false; },
    mkdirSync() {},
    writeFileSync(path, content) { files.set(path, content); },
    chownSync() {},
    chmodSync() {},
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
    rmSync() {},
    readFileSync(path) {
      if (!files.has(path)) throw new Error("ENOENT");
      return files.get(path);
    },
  };
}

const projection = {
  schemaVersion: 1,
  revision: "a".repeat(64),
  configuration: { enabled: true, central: { baseUrl: "https://192.168.1.10:8443" } },
};

function install({ filesystem, determineSourceAddress, payload }) {
  return createMlcAgentConfigPrivilegedHelper({
    filesystem,
    resolveExpectedOwner: () => ({ uid: 0, gid: 4242 }),
    resolveMlcAgentIds: () => ({ uid: 4242, gid: 4242 }),
    resolveServercomGid: () => 4243,
    determineSourceAddress,
    createStore: () => ({
      readProjection: () => projection,
      updateConfiguration: () => projection,
    }),
  }).execute({ action: "install-bootstrap", payload });
}

function bootstrapOf(filesystem) {
  return JSON.parse(filesystem.files.get("/var/lib/mlc-agent/bootstrap.json"));
}

test("le helper remplace l IP du formulaire par l IP source vers la Centrale", () => {
  const filesystem = memoryFilesystem();
  const calls = [];
  const result = install({
    filesystem,
    determineSourceAddress: ({ destination }) => {
      calls.push(destination);
      return "192.168.1.67";
    },
    payload: { host: "192.168.1.10", port: 8443, code: CODE, rebooturl: "http://192.168.0.50:3000" },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["192.168.1.10"], "la cible de routage est l hôte de la Centrale");
  const bootstrap = bootstrapOf(filesystem);
  assert.equal(bootstrap.reboot.baseUrl, "http://192.168.1.67:3000");
  assert.match(bootstrap.reboot.token, /^[a-f0-9]{64}$/);
  assert.equal(filesystem.files.has(REBOOT_TOKEN_PATH), true);
});

test("si la détermination échoue, l URL fournie reste le repli", () => {
  const filesystem = memoryFilesystem();
  const result = install({
    filesystem,
    determineSourceAddress: () => { throw new Error("refus"); },
    payload: { host: "192.168.1.10", port: 8443, code: CODE, rebooturl: "http://192.168.0.50:3000" },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(bootstrapOf(filesystem).reboot.baseUrl, "http://192.168.0.50:3000");
});

test("sans URL reboot, aucun canal n'est écrit et aucune détermination n'est tentée", () => {
  const filesystem = memoryFilesystem();
  let attempts = 0;
  const result = install({
    filesystem,
    determineSourceAddress: () => {
      attempts += 1;
      return "192.168.1.67";
    },
    payload: { host: "192.168.1.10", port: 8443, code: CODE },
  });

  assert.equal(result.ok, true);
  assert.equal(attempts, 0);
  assert.equal("reboot" in bootstrapOf(filesystem), false);
  assert.equal(filesystem.files.has(REBOOT_TOKEN_PATH), false);
});
