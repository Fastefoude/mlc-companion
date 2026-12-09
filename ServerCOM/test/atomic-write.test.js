"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { writeJsonAtomicSync } = require("../src/lib/atomic-write");

test("writeJsonAtomicSync écrit un JSON atomique dans un répertoire temporaire local", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-atomic-write-"));
  const target = path.join(directory, "state.json");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  writeJsonAtomicSync(target, { persisted: true });

  assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), { persisted: true });
  assert.deepEqual(fs.readdirSync(directory).filter((name) => name.includes(".tmp")), []);
});
