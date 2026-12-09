"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../app");

async function withServer(app, callback) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const fixture = {
  ok: true,
  action: "list",
  roots: [
    { source: "installed", path: "/modules", exists: true, mutable: true },
    { source: "extra", path: "/extra", exists: true, mutable: false },
  ],
  modules: [
    {
      id: "generic-http-3.1.0",
      source: "installed",
      mutable: true,
      status: "valid",
    },
  ],
  summary: { total: 1, installed: 1, extra: 0, valid: 1, incomplete: 0 },
};

test("GET /api/modules retourne le listing fourni sans mutation", async () => {
  let calls = 0;
  const app = createApp({
    listProvider: async () => {
      calls += 1;
      return fixture;
    },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/modules`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), fixture);
  });
  assert.equal(calls, 1);
});

test("POST /api/modules/import enregistre le ZIP en zone tampon puis délègue au helper", async (t) => {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "module-api-import-"));
  t.after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));
  let importedBytes;
  const app = createApp({
    listProvider: async () => fixture,
    stateRoot,
    importProvider: async (token) => {
      const archive = path.join(stateRoot, "uploads", `${token}.zip`);
      importedBytes = fs.readFileSync(archive);
      return { ok: true, action: "import", module: { id: "new-module-1.0.0" }, restartRequired: true };
    },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/modules/import`, {
      method: "POST",
      headers: { "content-type": "application/zip", "x-module-filename": "new-module-1.0.0.zip" },
      body: Buffer.from("PK fixture"),
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).module.id, "new-module-1.0.0");
  });
  assert.equal(importedBytes.toString(), "PK fixture");
});

test("GET /api/modules/:id/export télécharge le ZIP puis nettoie la zone temporaire", async (t) => {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "module-api-export-"));
  t.after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));
  const token = "abcdef0123456789abcdef0123456789";
  const archive = path.join(stateRoot, "exports", `${token}.zip`);
  const app = createApp({
    listProvider: async () => fixture,
    stateRoot,
    exportProvider: async (moduleId) => {
      fs.mkdirSync(path.dirname(archive), { recursive: true });
      fs.writeFileSync(archive, "ZIP-CONTENT");
      return {
        ok: true,
        action: "export",
        moduleId,
        downloadToken: token,
        filename: `${moduleId}.zip`,
        contentType: "application/zip",
      };
    },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/modules/generic-http-3.1.0/export`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.match(response.headers.get("content-disposition"), /generic-http-3\.1\.0\.zip/);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString(), "ZIP-CONTENT");
  });
  for (let attempt = 0; attempt < 20 && fs.existsSync(archive); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(fs.existsSync(archive), false);
});

test("DELETE /api/modules/:id délègue la mise en quarantaine", async () => {
  let receivedId;
  const app = createApp({
    listProvider: async () => fixture,
    quarantineProvider: async (moduleId) => {
      receivedId = moduleId;
      return { ok: true, action: "quarantine", moduleId, restartRequired: true };
    },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/modules/generic-http-3.1.0`, { method: "DELETE" });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).restartRequired, true);
  });
  assert.equal(receivedId, "generic-http-3.1.0");
});

test("GET /api/modules/status retourne les racines et le résumé", async () => {
  const app = createApp({ listProvider: async () => fixture });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/modules/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      roots: fixture.roots,
      summary: fixture.summary,
      readOnly: false,
    });
  });
});
