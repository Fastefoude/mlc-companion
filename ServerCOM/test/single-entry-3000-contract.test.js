"use strict";

const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const WebSocket = require("ws");
const { startTools } = require("../src/processes/startTools");

function fakeChild() {
  const child = new EventEmitter();
  child.kill = () => {};
  return child;
}

function request(server, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: server.address().port,
        path,
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
      }
    );
    req.once("error", reject);
    req.end();
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test("startTools force les outils migrés à écouter exclusivement sur 127.0.0.1", () => {
  const launches = [];
  startTools("C:/servercom", {}, {
    forkImpl: (script, _args, options) => {
      launches.push({ script: script.replaceAll("\\", "/"), env: options.env });
      return fakeChild();
    },
  });

  const expectedHosts = {
    "tools/server-log/server.js": "LOG_HOST",
    "tools/surface-plus/server.js": "SURFACE_PLUS_HOST",
    "tools/companion-module-manager/server.js": "MODULE_MANAGER_HOST",
    "tools/display-manager/server.js": "DISPLAY_MANAGER_HOST",
    "tools/security/server.js": "SECURITY_HOST",
  };

  for (const [suffix, hostVariable] of Object.entries(expectedHosts)) {
    const launch = launches.find((item) => item.script.endsWith(suffix));
    assert.ok(launch, `lancement absent: ${suffix}`);
    assert.equal(launch.env[hostVariable], "127.0.0.1", `${suffix} doit recevoir ${hostVariable}=127.0.0.1`);
  }
});

test("proxy HTTP supprime le préfixe /surface-plus et préserve le cookie de session", async (t) => {
  const { createToolProxy } = require("../src/server/tool-proxy");
  const upstream = http.createServer((req, res) => {
    assert.equal(req.url, "/api/status");
    assert.equal(req.headers.cookie, "MlcAuthToken=session-valide");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, source: "surface-plus" }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => closeServer(upstream));

  const proxy = createToolProxy({
    targets: { "/surface-plus": { host: "127.0.0.1", port: upstream.address().port } },
  });
  const gateway = http.createServer(proxy);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => closeServer(gateway));

  const response = await request(gateway, "/surface-plus/api/status", { cookie: "MlcAuthToken=session-valide" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true, source: "surface-plus" });
});

test("proxy HTTP retransmet un corps JSON déjà lu par Express", async (t) => {
  const express = require("express");
  const { createToolProxy } = require("../src/server/tool-proxy");
  const upstream = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      assert.equal(req.url, "/api/auth/change-password");
      assert.equal(body, JSON.stringify({ newPassword: "nouveau-secret", confirmPassword: "nouveau-secret" }));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => closeServer(upstream));

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    delete req.headers["content-length"];
    next();
  });
  app.use(createToolProxy({
    targets: { "/security": { host: "127.0.0.1", port: upstream.address().port } },
  }));
  const gateway = http.createServer(app);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => closeServer(gateway));

  const payload = JSON.stringify({ newPassword: "nouveau-secret", confirmPassword: "nouveau-secret" });
  const response = await new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: gateway.address().port,
      path: "/security/api/auth/change-password",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ statusCode: res.statusCode, body }));
    });
    req.once("error", reject);
    req.end(payload);
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true });
});

test("proxy HTTP laisse les routes principales hors préfixe continuer dans Express", async () => {
  const { createToolProxy } = require("../src/server/tool-proxy");
  const proxy = createToolProxy({ targets: { "/security": { host: "127.0.0.1", port: 3150 } } });
  let continued = false;
  const response = { statusCode: null, end: () => assert.fail("le proxy ne doit pas répondre pour /") };

  await proxy({ url: "/", headers: {} }, response, () => {
    continued = true;
  });

  assert.equal(continued, true);
});

test("proxy HTTP retourne 503 lorsque l'outil upstream est indisponible", async (t) => {
  const { createToolProxy } = require("../src/server/tool-proxy");
  const probe = http.createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const unavailablePort = probe.address().port;
  await closeServer(probe);

  const proxy = createToolProxy({
    targets: { "/security": { host: "127.0.0.1", port: unavailablePort } },
  });
  const gateway = http.createServer(proxy);
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => closeServer(gateway));

  const response = await request(gateway, "/security/api/health");
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { ok: false, error: { code: "TOOL_UNAVAILABLE" } });
});

test("/ws reste affecté au hub Manager tandis que /server-log/ws est relayé séparément", async (t) => {
  const { attachToolWebSocketProxy } = require("../src/server/tool-proxy");
  const upstream = new WebSocket.Server({ host: "127.0.0.1", port: 0 });
  await once(upstream, "listening");
  upstream.on("connection", (socket) => socket.send("server-log"));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const gateway = http.createServer((req, res) => res.writeHead(404).end());
  const managerHub = new WebSocket.Server({ noServer: true });
  managerHub.on("connection", (socket) => socket.send("manager"));
  gateway.on("upgrade", (request, socket, head) => {
    if (new URL(request.url, "http://localhost").pathname !== "/ws") return;
    managerHub.handleUpgrade(request, socket, head, (client) => managerHub.emit("connection", client, request));
  });
  attachToolWebSocketProxy(gateway, {
    path: "/server-log/ws",
    target: { host: "127.0.0.1", port: upstream.address().port, path: "/" },
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => closeServer(gateway));

  const port = gateway.address().port;
  const receiveFirstMessage = (path) => new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    client.once("message", (message) => {
      client.close();
      resolve(String(message));
    });
    client.once("error", reject);
  });

  assert.equal(await receiveFirstMessage("/ws"), "manager");
  assert.equal(await receiveFirstMessage("/server-log/ws"), "server-log");
});
