"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const WebSocket = require("ws");

const {
  createServerLogApp,
  attachServerLogWebSocket,
} = require("../app");

async function startFixture(overrides = {}) {
  const metricsCollector = overrides.metricsCollector || {
    collect: async () => ({ ok: true, collectedAt: "2026-07-14T15:00:00.000Z" }),
  };

  const journalHub = overrides.journalHub || {
    listLogSources: () => [{ key: "servercom", label: "ServerCOM", unit: "serverCOM.service" }],
    subscribe: (source, onLine) => {
      if (source !== "servercom") return null;
      onLine("boot");
      return () => {};
    },
    resolveLogSource: (key) => (key === "servercom" ? { key } : null),
  };

  const app = createServerLogApp({ metricsCollector, journalHub });
  const server = http.createServer(app);
  attachServerLogWebSocket(server, { journalHub });
  await new Promise((resolve) => server.listen(0, resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { server, url };
}

test("GET /api/health renvoie le snapshot collecté", async (t) => {
  const { server, url } = await startFixture();
  t.after(() => server.close());

  const response = await fetch(`${url}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.collectedAt, "2026-07-14T15:00:00.000Z");
});

test("GET /api/health renvoie 503 si le collecteur échoue", async (t) => {
  const { server, url } = await startFixture({
    metricsCollector: {
      collect: async () => {
        throw new Error("collect-failed");
      },
    },
  });
  t.after(() => server.close());

  const response = await fetch(`${url}/api/health`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error.code, "HEALTH_UNAVAILABLE");
});

test("GET /api/log-sources expose les sources whitelistées", async (t) => {
  const { server, url } = await startFixture();
  t.after(() => server.close());

  const response = await fetch(`${url}/api/log-sources`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(Array.isArray(body.sources), true);
  assert.equal(body.sources[0].key, "servercom");
});

test("WS subscribe refuse une source inconnue", async (t) => {
  const { server, url } = await startFixture();
  t.after(() => server.close());

  const ws = new WebSocket(url.replace("http", "ws"));
  await new Promise((resolve) => ws.once("open", resolve));

  const messages = [];
  ws.on("message", (payload) => {
    messages.push(JSON.parse(String(payload)));
  });

  ws.send(JSON.stringify({ type: "subscribe", source: "unknown" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  ws.close();

  assert.equal(messages.some((msg) => msg.type === "error" && msg.code === "LOG_SOURCE_INVALID"), true);
});

test("WS subscribe route les lignes de la source validée", async (t) => {
  const journalHub = {
    listLogSources: () => [{ key: "servercom", label: "ServerCOM", unit: "serverCOM.service" }],
    resolveLogSource: (key) => (key === "servercom" ? { key } : null),
    subscribe: (_source, onLine) => {
      onLine("line-from-stream");
      return () => {};
    },
  };

  const { server, url } = await startFixture({ journalHub });
  t.after(() => server.close());

  const ws = new WebSocket(url.replace("http", "ws"));
  await new Promise((resolve) => ws.once("open", resolve));

  const lines = [];
  ws.on("message", (payload) => {
    const msg = JSON.parse(String(payload));
    if (msg.type === "line") lines.push(msg.line);
  });

  ws.send(JSON.stringify({ type: "subscribe", source: "servercom" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  ws.close();

  assert.deepEqual(lines, ["line-from-stream"]);
});
