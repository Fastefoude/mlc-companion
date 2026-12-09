"use strict";

// Régression enrôlement (terrain Pi, 2026-12-09) : après le lot 2,
// `/etc/mlc-agent/agent.json` porte `rebootEnabled: true` écrit par
// install-mlc-agent.sh. Le store de projection du manager le refusait
// (`MLC_AGENT_CONFIG_UNAVAILABLE`), donc install-bootstrap échouait et plus
// aucun enrôlement n'était possible.
//
// Ce test compose le VRAI store + le VRAI helper install-bootstrap sur doubles
// en mémoire : aucun réseau, aucun socket, aucun sudo, aucun Pi.

const test = require("node:test");
const assert = require("node:assert/strict");

const { createMlcAgentConfigProjectionStore } = require("../tools/mlc-agent-manager/config-projection-store");
const {
  CONFIG_PATH,
  BOOTSTRAP_PATH,
  createMlcAgentConfigPrivilegedHelper,
} = require("../tools/mlc-agent-manager/privileged-helper");

const CA = ["-----BEGIN CERTIFICATE-----", "MIIBmTCCAU+gAwIBAgIUexemple", "-----END CERTIFICATE-----"].join("\n") + "\n";
const TOKEN = "Zx9".repeat(14) + "A";
const STATE_DIRECTORY = "/var/lib/mlc-agent";
const GROUP_ID = 4242;

function encodeLocal({ centralBaseUrl, token = TOKEN, caCertificatePem = CA } = {}) {
  const payload = JSON.stringify({ v: 1, u: centralBaseUrl, t: token, c: caCertificatePem });
  return `mlc1.${Buffer.from(payload, "utf8").toString("base64url")}`;
}

/** Double de filesystem : agent.json régulier 0640 root:4242 + arbre d'état. */
function fakeFilesystem({ agentConfig }) {
  const files = new Map([[CONFIG_PATH, agentConfig]]);
  const dirs = new Set([STATE_DIRECTORY]);
  const metadataByPath = new Map([[CONFIG_PATH, {
    isFile: () => true,
    isSymbolicLink: () => false,
    mode: 0o100640,
    uid: 0,
    gid: GROUP_ID,
  }]]);
  return {
    files,
    dirs,
    lstatSync(target) {
      if (dirs.has(target)) return { isDirectory: () => true, isSymbolicLink: () => false };
      const value = metadataByPath.get(target);
      if (!value) throw new Error("absent");
      return value;
    },
    existsSync(target) {
      return files.has(target) || dirs.has(target);
    },
    readFileSync(target) {
      if (!files.has(target)) throw new Error("absent");
      return files.get(target);
    },
    writeFileSync(target, content, options) {
      files.set(target, String(content));
      // Le staging du store est créé par root (groupe primaire 0) puis normalisé.
      metadataByPath.set(target, {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode: 0o100000 | (options && typeof options.mode === "number" ? options.mode : 0o600),
        uid: 0,
        gid: 0,
      });
    },
    chmodSync(target, mode) {
      const current = metadataByPath.get(target);
      metadataByPath.set(target, { ...current, mode: 0o100000 | mode });
    },
    chownSync(target, uid, gid) {
      const current = metadataByPath.get(target);
      metadataByPath.set(target, { ...current, uid, gid });
    },
    renameSync(from, to) {
      if (!files.has(from)) throw new Error("absent");
      files.set(to, files.get(from));
      files.delete(from);
      if (metadataByPath.has(from)) {
        metadataByPath.set(to, metadataByPath.get(from));
        metadataByPath.delete(from);
      }
    },
    rmSync(target) {
      files.delete(target);
      metadataByPath.delete(target);
    },
  };
}

function helperWith(filesystem) {
  const store = createMlcAgentConfigProjectionStore({
    configPath: CONFIG_PATH,
    expectedOwner: { uid: 0, gid: GROUP_ID },
    filesystem,
  });
  return createMlcAgentConfigPrivilegedHelper({
    createStore: () => store,
    filesystem,
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: GROUP_ID }),
  });
}

test("install-bootstrap accepte l agent.json installé avec rebootEnabled:true et le préserve", () => {
  const filesystem = fakeFilesystem({
    agentConfig: JSON.stringify({
      formatVersion: 1,
      enabled: false,
      rebootEnabled: true,
      central: { baseUrl: "https://mlc-central.invalid" },
    }),
  });
  const helper = helperWith(filesystem);

  const result = helper.execute({
    action: "install-bootstrap",
    payload: { host: "mlc-central.lan", port: 8443, code: encodeLocal({ centralBaseUrl: "https://mlc-central.lan:8443" }) },
  });

  assert.equal(result.ok, true);
  const published = JSON.parse(filesystem.files.get(CONFIG_PATH));
  assert.equal(published.enabled, true);
  assert.equal(published.rebootEnabled, true);
  assert.equal(published.central.baseUrl, "https://mlc-central.lan:8443");
  const bootstrap = JSON.parse(filesystem.files.get(BOOTSTRAP_PATH));
  assert.equal(bootstrap.formatVersion, 1);
  assert.equal(bootstrap.central.baseUrl, "https://mlc-central.lan:8443");
});

test("install-bootstrap refuse un rebootEnabled non booléen sans rien publier", () => {
  const initial = JSON.stringify({
    formatVersion: 1,
    enabled: false,
    rebootEnabled: "true",
    central: { baseUrl: "https://mlc-central.invalid" },
  });
  const filesystem = fakeFilesystem({ agentConfig: initial });
  const helper = helperWith(filesystem);

  assert.throws(() => helper.execute({
    action: "install-bootstrap",
    payload: { host: "mlc-central.lan", port: 8443, code: encodeLocal({ centralBaseUrl: "https://mlc-central.lan:8443" }) },
  }), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });

  assert.equal(filesystem.files.get(CONFIG_PATH), initial);
  assert.equal(filesystem.files.has(BOOTSTRAP_PATH), false);
});
