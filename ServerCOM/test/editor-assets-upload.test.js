const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const http = require("node:http");

const { createApp } = require("../src/server/createApp");

function createTestServer() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-editor-assets-"));
  const app = createApp(baseDir, {
    config: { surfacePlusAutostart: false },
    configPath: path.join(baseDir, "config.json"),
    validateProject: () => {},
    loadProject: () => true,
  });
  const server = http.createServer(app);
  return { baseDir, server };
}

test("editor accepts an image payload larger than Express default JSON limit", async (t) => {
  const { baseDir, server } = createTestServer();
  t.after(() => {
    server.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const dataUrl = `data:image/png;base64,${"A".repeat(150_000)}`;

  const response = await fetch(`http://127.0.0.1:${port}/editor/upload-asset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: "large-enough.png", dataUrl }),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body, { ok: true, path: "/img/large-enough.png" });
  assert.equal(
    fs.existsSync(path.join(baseDir, "public", "img", "large-enough.png")),
    true
  );
});

test("editor still rejects a decoded image larger than 8 MiB", async (t) => {
  const { baseDir, server } = createTestServer();
  t.after(() => {
    server.close();
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  // >8 Mio après décodage, tout en restant sous la limite JSON de 12 Mio.
  const dataUrl = `data:image/png;base64,${"A".repeat(11 * 1024 * 1024)}`;

  const response = await fetch(`http://127.0.0.1:${port}/editor/upload-asset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: "too-large.png", dataUrl }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.deepEqual(body, { ok: false, error: "Fichier trop gros (>8MB)" });
});
