"use strict";

// Jeton reboot ServerCOM : génération à l'installation de l'invitation,
// stockage 0600 root:servercom, et vérification en temps constant côté helper.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createMlcAgentConfigPrivilegedHelper,
  REBOOT_TOKEN_DIRECTORY,
  REBOOT_TOKEN_PATH,
} = require("../tools/mlc-agent-manager/privileged-helper");

const TOKEN = "b".repeat(43);
const CA = "-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n";
const CODE = `mlc1.${Buffer.from(JSON.stringify({
  v: 1, u: "https://mlc-central.example.invalid", t: TOKEN, c: CA,
})).toString("base64url")}`;

function memoryFilesystem({ tokenFile = null } = {}) {
  const files = new Map();
  const ops = [];
  if (tokenFile !== null) files.set(REBOOT_TOKEN_PATH, tokenFile);
  return {
    ops,
    files,
    lstatSync(path) {
      if (path !== "/var/lib/mlc-agent") throw new Error("ENOENT");
      return { isDirectory: () => true, isSymbolicLink: () => false };
    },
    existsSync() { return false; },
    mkdirSync() { ops.push({ op: "mkdir", path: REBOOT_TOKEN_DIRECTORY }); },
    writeFileSync(path, content, options) {
      files.set(path, content);
      ops.push({ op: "write", path, mode: options?.mode });
    },
    chownSync(path, uid, gid) { ops.push({ op: "chown", path, uid, gid }); },
    chmodSync(path, mode) { ops.push({ op: "chmod", path, mode }); },
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
    rmSync() {},
    readFileSync(path) {
      if (!files.has(path)) throw new Error("ENOENT");
      return files.get(path);
    },
  };
}

function helperWith(filesystem, projection) {
  return createMlcAgentConfigPrivilegedHelper({
    filesystem,
    resolveExpectedOwner: () => ({ uid: 0, gid: 4242 }),
    resolveMlcAgentIds: () => ({ uid: 4242, gid: 4242 }),
    resolveServercomGid: () => 4243,
    // Détermination d'IP source explicitement impossible ici : ces tests
    // couvrent le jeton, pas le calcul d'origine (voir
    // mlc-agent-reboot-source-url.test.js). Le repli doit rester l'URL fournie.
    determineSourceAddress: () => { throw new Error("refus"); },
    createStore: () => ({
      readProjection: () => projection,
      updateConfiguration: () => projection,
    }),
  });
}

const projection = {
  schemaVersion: 1,
  revision: "a".repeat(64),
  configuration: { enabled: true, central: { baseUrl: "https://mlc-central.example.invalid" } },
};

test("installer l'invitation génère un jeton reboot 0600 root:servercom et le place dans le bootstrap", () => {
  const filesystem = memoryFilesystem();
  const result = helperWith(filesystem, projection).execute({
    action: "install-bootstrap",
    payload: { host: "192.168.1.10", port: 8443, code: CODE, rebooturl: "http://192.168.1.50:3000" },
  });
  assert.equal(result.ok, true);

  const tokenWrite = filesystem.ops.find((op) => op.op === "write" && String(op.path).startsWith(`${REBOOT_TOKEN_PATH}.staging-`));
  assert.ok(tokenWrite, "le fichier jeton doit être écrit via un staging");
  assert.equal(tokenWrite.mode, 0o600);
  const token = filesystem.files.get(REBOOT_TOKEN_PATH).trim();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.deepEqual(filesystem.ops.find((op) => op.op === "chown" && op.path === tokenWrite.path), { op: "chown", path: tokenWrite.path, uid: 0, gid: 4243 });
  assert.equal(filesystem.ops.find((op) => op.op === "chmod" && op.path === tokenWrite.path).mode, 0o600);

  const bootstrap = JSON.parse(filesystem.files.get("/var/lib/mlc-agent/bootstrap.json"));
  // Repli explicite : le double refuse la détermination d'IP source, donc l'URL
  // reboot fournie à l'installation est conservée telle quelle.
  assert.deepEqual(bootstrap.reboot, { baseUrl: "http://192.168.1.50:3000", token });
  assert.equal(bootstrap.token, TOKEN);
});

test("le jeton reboot est absent quand aucune origine reboot n'est fournie", () => {
  const filesystem = memoryFilesystem();
  const result = helperWith(filesystem, projection).execute({
    action: "install-bootstrap",
    payload: { host: "192.168.1.10", port: 8443, code: CODE },
  });
  assert.equal(result.ok, true);
  assert.equal(filesystem.files.has(REBOOT_TOKEN_PATH), false);
  assert.equal("reboot" in JSON.parse(filesystem.files.get("/var/lib/mlc-agent/bootstrap.json")), false);
});

test("verify-reboot-token accepte le jeton stocké et refuse un autre jeton", () => {
  const token = "c".repeat(64);
  const filesystem = memoryFilesystem({ tokenFile: `${token}\n` });
  const helper = helperWith(filesystem, projection);
  assert.deepEqual(helper.execute({ action: "verify-reboot-token", payload: { token } }), { ok: true, accepted: true });
  assert.deepEqual(helper.execute({ action: "verify-reboot-token", payload: { token: "d".repeat(64) } }), { ok: true, accepted: false });
  assert.deepEqual(helper.execute({ action: "verify-reboot-token", payload: { token: "pas-un-jeton" } }), { ok: true, accepted: false });
});

test("verify-reboot-token signale un jeton illisible sans divulguer le secret", () => {
  const filesystem = memoryFilesystem();
  const result = helperWith(filesystem, projection).execute({
    action: "verify-reboot-token",
    payload: { token: "e".repeat(64) },
  });
  assert.deepEqual(result, { ok: false, error: { code: "MLC_REBOOT_TOKEN_UNAVAILABLE" } });
});
