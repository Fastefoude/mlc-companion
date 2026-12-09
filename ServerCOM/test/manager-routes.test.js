"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../src/server/createApp");

test("save-project restaure le projet précédent si le reload échoue", async (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-project-save-"));
  const projectPath = path.join(baseDir, "project.json");
  const previous = { version: 1, marker: "previous" };
  fs.writeFileSync(projectPath, JSON.stringify(previous), "utf8");

  const app = createApp(baseDir, {
    config: {},
    validateProject: () => {},
    loadProject: () => false,
  });
  const server = app.listen(0);
  t.after(() => {
    server.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/editor/save-project`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ version: 1, marker: "candidate" }),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(JSON.parse(fs.readFileSync(projectPath, "utf8")), previous);
  assert.deepEqual(fs.readdirSync(baseDir).filter((name) => name.includes(".tmp")), []);
});
