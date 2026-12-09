"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createMlcAgentConfigProjectionStore } = require("../tools/mlc-agent-manager/app");

const configPath = "/etc/mlc-agent/agent.json";
const originalContent = JSON.stringify({
  formatVersion: 1,
  enabled: true,
  central: { baseUrl: "https://mlc-central.example.invalid" },
  device: { publicId: "mlc-device-001" },
});

function metadata() {
  return {
    isFile: () => true,
    isSymbolicLink: () => false,
    mode: 0o100640,
    uid: 0,
    gid: 4242,
  };
}

function createFilesystem() {
  const files = new Map([[configPath, originalContent]]);
  const calls = { write: [], rename: [], remove: [] };
  return {
    calls,
    files,
    lstatSync(path) {
      if (!files.has(path)) throw new Error("absent");
      return metadata();
    },
    readFileSync(path) {
      if (!files.has(path)) throw new Error("absent");
      return files.get(path);
    },
    writeFileSync(path, content) {
      calls.write.push(path);
      files.set(path, String(content));
    },
    chmodSync() {},
    chownSync() {},
    renameSync(from, to) {
      calls.rename.push([from, to]);
      if (to === configPath) throw new Error("échec de publication injecté");
      files.set(to, files.get(from));
      files.delete(from);
    },
    rmSync(path) {
      calls.remove.push(path);
      files.delete(path);
    },
  };
}

function createSuccessfulFilesystem(initialContent) {
  const files = new Map([[configPath, initialContent]]);
  return {
    files,
    lstatSync(path) {
      if (!files.has(path)) throw new Error("absent");
      return metadata();
    },
    readFileSync(path) {
      if (!files.has(path)) throw new Error("absent");
      return files.get(path);
    },
    writeFileSync(path, content) {
      files.set(path, String(content));
    },
    chmodSync() {},
    chownSync() {},
    renameSync(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    rmSync(path) {
      files.delete(path);
    },
  };
}

function createOwnershipAwareFilesystem(initialContent) {
  const files = new Map([[configPath, initialContent]]);
  const metadataByPath = new Map([[configPath, metadata()]]);
  const calls = { write: [], chmod: [], chown: [], rename: [], remove: [] };
  return {
    calls,
    files,
    lstatSync(path) {
      const value = metadataByPath.get(path);
      if (!value) throw new Error("absent");
      return value;
    },
    readFileSync(path) {
      if (!files.has(path)) throw new Error("absent");
      return files.get(path);
    },
    writeFileSync(path, content, options) {
      calls.write.push([path, options]);
      files.set(path, String(content));
      // Reproduit le fichier de staging créé par root avec son groupe primaire.
      metadataByPath.set(path, {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode: 0o100600,
        uid: 0,
        gid: 0,
      });
    },
    chmodSync(path, mode) {
      calls.chmod.push([path, mode]);
      const current = metadataByPath.get(path);
      metadataByPath.set(path, { ...current, mode: 0o100000 | mode });
    },
    chownSync(path, uid, gid) {
      calls.chown.push([path, uid, gid]);
      const current = metadataByPath.get(path);
      metadataByPath.set(path, { ...current, uid, gid });
    },
    renameSync(from, to) {
      calls.rename.push([from, to]);
      files.set(to, files.get(from));
      files.delete(from);
      metadataByPath.set(to, metadataByPath.get(from));
      metadataByPath.delete(from);
    },
    rmSync(path) {
      calls.remove.push(path);
      files.delete(path);
      metadataByPath.delete(path);
    },
  };
}

test("store de mutation conserve l absence de device : aucune identite inventee ni device null publie", () => {
  const initial = JSON.stringify({
    formatVersion: 1,
    enabled: false,
    central: { baseUrl: "https://mlc-central.invalid" },
  });
  const filesystem = createSuccessfulFilesystem(initial);
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });

  const projection = store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: { enabled: true, central: { baseUrl: "https://mlc-central.lan" } },
  });

  const published = JSON.parse(filesystem.files.get(configPath));
  assert.deepEqual(published, {
    formatVersion: 1,
    enabled: true,
    central: { baseUrl: "https://mlc-central.lan" },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(published, "device"), false);
  assert.equal(projection.configuration.device, null);
});

test("store prépare propriétaire, groupe et mode stricts avant la publication atomique", () => {
  const filesystem = createOwnershipAwareFilesystem(originalContent);
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });

  const projection = store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: { enabled: false, central: { baseUrl: "https://mlc-central.example.invalid" } },
  });

  assert.equal(projection.configuration.enabled, false);
  assert.equal(filesystem.calls.chmod.length, 1);
  assert.equal(filesystem.calls.chmod[0][1], 0o640);
  assert.equal(filesystem.calls.chown.length, 1);
  assert.deepEqual(filesystem.calls.chown[0].slice(1), [0, 4242]);
  assert.equal(filesystem.calls.rename.length, 1);
  const publishedMetadata = filesystem.lstatSync(configPath);
  assert.equal(publishedMetadata.mode & 0o777, 0o640);
  assert.equal(publishedMetadata.uid, 0);
  assert.equal(publishedMetadata.gid, 4242);
});

test("store de mutation nettoie le staging et conserve la configuration active si la publication atomique échoue", () => {
  const filesystem = createFilesystem();
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });
  const expectedRevision = store.readProjection().revision;

  assert.throws(() => store.updateConfiguration({
    expectedRevision,
    configuration: {
      enabled: false,
      central: { baseUrl: "https://mlc-central.example.invalid" },
    },
  }), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });

  assert.equal(filesystem.files.get(configPath), originalContent);
  assert.deepEqual(
    [...filesystem.files.keys()].filter((path) => path !== configPath),
    [],
  );
  assert.equal(filesystem.calls.write.length, 1);
  assert.equal(filesystem.calls.rename.length, 1);
  assert.deepEqual(filesystem.calls.remove, [filesystem.calls.write[0]]);
});

const rebootInitialContent = JSON.stringify({
  formatVersion: 1,
  enabled: false,
  rebootEnabled: true,
  central: { baseUrl: "https://mlc-central.invalid" },
});

test("store de mutation préserve le rebootEnabled installé quand la mutation ne le porte pas", () => {
  const filesystem = createSuccessfulFilesystem(rebootInitialContent);
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });

  store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: { enabled: true, central: { baseUrl: "https://mlc-central.lan" } },
  });

  const published = JSON.parse(filesystem.files.get(configPath));
  assert.deepEqual(published, {
    formatVersion: 1,
    enabled: true,
    rebootEnabled: true,
    central: { baseUrl: "https://mlc-central.lan" },
  });
});

test("store de mutation n'invente pas rebootEnabled quand la configuration installée ne le porte pas", () => {
  const filesystem = createSuccessfulFilesystem(originalContent);
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });

  store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: { enabled: false, central: { baseUrl: "https://mlc-central.invalid" } },
  });

  const published = JSON.parse(filesystem.files.get(configPath));
  assert.equal(Object.prototype.hasOwnProperty.call(published, "rebootEnabled"), false);
});

test("store de mutation écrit un rebootEnabled explicite et valide", () => {
  const filesystem = createSuccessfulFilesystem(rebootInitialContent);
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });

  store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: {
      enabled: true,
      rebootEnabled: false,
      central: { baseUrl: "https://mlc-central.invalid" },
    },
  });

  const published = JSON.parse(filesystem.files.get(configPath));
  assert.equal(published.rebootEnabled, false);
});

test("store de mutation refuse un rebootEnabled non booléen sans toucher au fichier", () => {
  const filesystem = createSuccessfulFilesystem(rebootInitialContent);
  const store = createMlcAgentConfigProjectionStore({
    configPath,
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem,
  });

  assert.throws(() => store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: {
      enabled: true,
      rebootEnabled: "true",
      central: { baseUrl: "https://mlc-central.invalid" },
    },
  }), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });

  assert.equal(filesystem.files.get(configPath), rebootInitialContent);
});

const projectRoot = path.resolve(__dirname, "..");
const dockerCheck = spawnSync("docker", ["image", "inspect", "node:20-alpine"], { encoding: "utf8", timeout: 30000 });

test("conteneur Linux isolé conserve root:groupe et 0640 sur deux publications", {
  skip: dockerCheck.status === 0 ? false : "image Docker locale node:20-alpine indisponible",
}, () => {
  const result = spawnSync("docker", [
    "run", "--rm", "--network", "none",
    "--mount", `type=bind,src=${projectRoot},dst=/project,readonly`,
    "node:20-alpine", "node", "/project/test/fixtures/verify-config-projection-store-posix.js",
  ], { encoding: "utf8", timeout: 120000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
