"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createApp } = require("../src/server/createApp");

test("les routes Éditeur écrivent projet et assets dans les chemins persistants injectés", async (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-code-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-state-"));
  const projectPath = path.join(stateDir, "project.json");
  const assetsDir = path.join(stateDir, "assets");
  const initialProject = { version: 1, marker: "persisted" };
  fs.writeFileSync(projectPath, JSON.stringify(initialProject), "utf8");

  let reloads = 0;
  const app = createApp(baseDir, {
    config: { surfacePlusAutostart: false },
    configPath: path.join(stateDir, "config.json"),
    projectPath,
    assetsDir,
    validateProject: () => {},
    loadProject: () => {
      reloads += 1;
      return true;
    },
  });
  const server = http.createServer(app);
  t.after(() => {
    server.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;

  const projectResponse = await fetch(`${origin}/editor/project.json`);
  assert.equal(projectResponse.status, 200);
  assert.deepEqual(await projectResponse.json(), initialProject);

  const uploadResponse = await fetch(`${origin}/editor/upload-asset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      filename: "persistent.png",
      dataUrl: "data:image/png;base64,AA==",
    }),
  });
  assert.equal(uploadResponse.status, 200);
  assert.equal(fs.existsSync(path.join(assetsDir, "persistent.png")), true);
  assert.equal(fs.existsSync(path.join(baseDir, "public", "img", "persistent.png")), false);

  const nextProject = { version: 1, marker: "updated" };
  const saveResponse = await fetch(`${origin}/editor/save-project`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(nextProject),
  });
  assert.equal(saveResponse.status, 200, await saveResponse.text());
  assert.deepEqual(JSON.parse(fs.readFileSync(projectPath, "utf8")), nextProject);
  assert.equal(reloads, 1);
});
