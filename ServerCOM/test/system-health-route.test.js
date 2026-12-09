"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/server/createApp");

test("GET /system-health retourne les métriques système", async (t) => {
  const baseDir = process.cwd();
  const app = createApp(baseDir, {
    config: {},
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: { code: "AUTH_REQUIRED" } }),
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  // La route /system-health est publique (pas d'auth requise)
  const response = await fetch(`http://127.0.0.1:${server.address().port}/system-health`);
  
  assert.equal(response.status, 200);
  const data = await response.json();
  
  // Structure attendue
  assert.equal(data.ok, true);
  assert.ok(data.cpu !== undefined || data.memory !== undefined || data.disk !== undefined || data.temperature !== undefined);
  
  // CPU
  if (data.cpu) {
    assert.ok(data.cpu.status === "ok" || data.cpu.status === "warming");
    assert.strictEqual(typeof data.cpu.percentUsed === "number" || data.cpu.percentUsed === null, true);
  }

  // Memory
  if (data.memory) {
    assert.ok(data.memory.status === "ok" || data.memory.status === "unavailable");
  }

  // Disk
  if (data.disk) {
    assert.ok(data.disk.status === "ok" || data.disk.status === "unavailable");
  }

  // Temperature
  if (data.temperature) {
    assert.ok(data.temperature.status === "ok" || data.temperature.status === "warning" || data.temperature.status === "critical" || data.temperature.status === "unavailable");
  }
});

test("GET /system-health gère l'erreur gracieusement", async (t) => {
  const baseDir = process.cwd();
  const app = createApp(baseDir, {
    config: {},
    authMiddleware: (_req, res) => res.status(401).json({ ok: false, error: "AUTH_REQUIRED" }),
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  // Même sur Windows (où /proc n'existe pas), la route doit retourner ok:true avec des valeurs unavailable
  const response = await fetch(`http://127.0.0.1:${server.address().port}/system-health`);
  const data = await response.json();
  
  // Le fallback "unavailable" est acceptable
  assert.equal(data.ok, true);
});