"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMlcAgentConfigProjectionStore } = require("../tools/mlc-agent-manager/app");

function createFilesystem({ content, metadata } = {}) {
  return {
    lstatSync() {
      return metadata;
    },
    readFileSync() {
      return content;
    },
  };
}

test("store de projection lit la configuration non secrète régulière et produit sa révision", () => {
  assert.equal(typeof createMlcAgentConfigProjectionStore, "function");

  const store = createMlcAgentConfigProjectionStore({
    configPath: "/etc/mlc-agent/agent.json",
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem: createFilesystem({
      metadata: {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode: 0o100640,
        uid: 0,
        gid: 4242,
      },
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        central: { baseUrl: "https://mlc-central.example.invalid" },
        device: { publicId: "mlc-device-001" },
      }),
    }),
  });

  assert.deepEqual(store.readProjection(), {
    schemaVersion: 1,
    revision: "987d4844982b8868b32d0ca22282263c7c0df5f2841483290402919897d6d505",
    configuration: {
      enabled: true,
      central: { baseUrl: "https://mlc-central.example.invalid" },
      device: { publicId: "mlc-device-001" },
    },
  });
});

test("store de projection accepte une configuration sans device : publicId null tant que non enrôlé", () => {
  const configuration = {
    formatVersion: 1,
    enabled: false,
    central: { baseUrl: "https://mlc-central.invalid" },
  };
  const store = createMlcAgentConfigProjectionStore({
    configPath: "/etc/mlc-agent/agent.json",
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem: createFilesystem({
      metadata: {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode: 0o100640,
        uid: 0,
        gid: 4242,
      },
      content: JSON.stringify(configuration),
    }),
  });

  const projection = store.readProjection();
  assert.deepEqual(projection.configuration, {
    enabled: false,
    central: { baseUrl: "https://mlc-central.invalid" },
    device: null,
  });
  assert.match(projection.revision, /^[a-f0-9]{64}$/);
});

for (const interval of [1_000, 300_000]) {
  test(`store de projection accepte realtimeVariablesIntervalMs installé (${interval}) sans le publier`, () => {
    const store = createMlcAgentConfigProjectionStore({
      configPath: "/etc/mlc-agent/agent.json",
      expectedOwner: { uid: 0, gid: 4242 },
      filesystem: createFilesystem({
        metadata: {
          isFile: () => true,
          isSymbolicLink: () => false,
          mode: 0o100640,
          uid: 0,
          gid: 4242,
        },
        content: JSON.stringify({
          formatVersion: 1,
          enabled: false,
          realtimeVariablesIntervalMs: interval,
          central: { baseUrl: "https://mlc-central.invalid" },
        }),
      }),
    });

    const projection = store.readProjection();
    assert.deepEqual(projection.configuration, {
      enabled: false,
      central: { baseUrl: "https://mlc-central.invalid" },
      device: null,
    });
  });
}

for (const rebootEnabled of [true, false]) {
  test(`store de projection accepte rebootEnabled installé (${rebootEnabled}) sans le publier`, () => {
    const store = createMlcAgentConfigProjectionStore({
      configPath: "/etc/mlc-agent/agent.json",
      expectedOwner: { uid: 0, gid: 4242 },
      filesystem: createFilesystem({
        metadata: {
          isFile: () => true,
          isSymbolicLink: () => false,
          mode: 0o100640,
          uid: 0,
          gid: 4242,
        },
        // Forme exacte écrite par install-mlc-agent.sh au lot 2.
        content: JSON.stringify({
          formatVersion: 1,
          enabled: false,
          rebootEnabled,
          central: { baseUrl: "https://mlc-central.invalid" },
        }),
      }),
    });

    const projection = store.readProjection();
    assert.deepEqual(projection.configuration, {
      enabled: false,
      central: { baseUrl: "https://mlc-central.invalid" },
      device: null,
    });
    assert.equal(projection.configuration.rebootEnabled, undefined);
  });
}

test("store de projection refuse un rebootEnabled non booléen", () => {
  const store = createMlcAgentConfigProjectionStore({
    configPath: "/etc/mlc-agent/agent.json",
    expectedOwner: { uid: 0, gid: 4242 },
    filesystem: createFilesystem({
      metadata: {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode: 0o100640,
        uid: 0,
        gid: 4242,
      },
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        rebootEnabled: "true",
        central: { baseUrl: "https://mlc-central.example.invalid" },
      }),
    }),
  });

  assert.throws(() => store.readProjection(), { message: "MLC_AGENT_CONFIG_UNAVAILABLE" });
});

for (const [label, metadata, content] of [
  [
    "un lien symbolique",
    { isFile: () => false, isSymbolicLink: () => true, mode: 0o120777, uid: 0, gid: 4242 },
    "{}",
  ],
  [
    "des permissions relâchées",
    { isFile: () => true, isSymbolicLink: () => false, mode: 0o100644, uid: 0, gid: 4242 },
    "{}",
  ],
  [
    "un propriétaire inattendu",
    { isFile: () => true, isSymbolicLink: () => false, mode: 0o100640, uid: 1000, gid: 4242 },
    "{}",
  ],
  [
    "un champ secret non autorisé",
    { isFile: () => true, isSymbolicLink: () => false, mode: 0o100640, uid: 0, gid: 4242 },
    JSON.stringify({
      formatVersion: 1,
      enabled: true,
      central: { baseUrl: "https://mlc-central.example.invalid" },
      device: { publicId: "mlc-device-001" },
      bootstrap: "interdit",
    }),
  ],
]) {
  test(`store de projection refuse ${label} sans exposer de détail filesystem`, () => {
    const store = createMlcAgentConfigProjectionStore({
      configPath: "/etc/mlc-agent/agent.json",
      expectedOwner: { uid: 0, gid: 4242 },
      filesystem: createFilesystem({ metadata, content }),
    });

    assert.throws(() => store.readProjection(), { message: "MLC_AGENT_CONFIG_UNAVAILABLE" });
  });
}
