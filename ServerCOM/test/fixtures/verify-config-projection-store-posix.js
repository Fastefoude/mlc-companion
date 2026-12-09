"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMlcAgentConfigProjectionStore } = require("/project/tools/mlc-agent-manager/config-projection-store");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-config-projection-"));
const configPath = path.join(directory, "agent.json");
const expectedOwner = { uid: 0, gid: 4242 };

try {
  fs.writeFileSync(configPath, JSON.stringify({
    formatVersion: 1,
    enabled: false,
    central: { baseUrl: "https://mlc-central.invalid" },
  }), { mode: 0o640 });
  fs.chmodSync(configPath, 0o640);
  fs.chownSync(configPath, expectedOwner.uid, expectedOwner.gid);

  const store = createMlcAgentConfigProjectionStore({ configPath, expectedOwner });
  const first = store.updateConfiguration({
    expectedRevision: store.readProjection().revision,
    configuration: { enabled: true, central: { baseUrl: "https://mlc-central.example.invalid" } },
  });
  const second = store.updateConfiguration({
    expectedRevision: first.revision,
    configuration: { enabled: false, central: { baseUrl: "https://mlc-central.example.invalid" } },
  });

  assert.equal(second.configuration.enabled, false);
  const metadata = fs.lstatSync(configPath);
  assert.equal(metadata.isFile(), true);
  assert.equal(metadata.isSymbolicLink(), false);
  assert.deepEqual([metadata.uid, metadata.gid, metadata.mode & 0o777], [0, 4242, 0o640]);
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
