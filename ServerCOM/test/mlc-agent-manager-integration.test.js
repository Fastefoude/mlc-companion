"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const http = require("node:http");
const { once } = require("node:events");
const { createToolProxy } = require("../src/server/tool-proxy");
const { createMlcAgentManagerLoopbackApp } = require("../tools/mlc-agent-manager/app");

function request(server, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ statusCode: res.statusCode, body }));
    });
    req.once("error", reject);
    req.end();
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

const indexSource = fs.readFileSync(path.join(__dirname, "..", "src", "index.js"), "utf8");


test("entrypoint ServerCOM proxyfie mlc-agent-manager vers son unique port loopback", () => {
  assert.match(indexSource, /"\/mlc-agent": \{ host: "127\.0\.0\.1", port: 3160 \}/);
});

test("la projection mlc-agent traverse le proxy vers l’application loopback sans chemin système", async (t) => {
  assert.equal(typeof createMlcAgentManagerLoopbackApp, "function");
  const upstream = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: {
      readProjection: () => ({
        schemaVersion: 1,
        revision: "c".repeat(64),
        configuration: {
          enabled: true,
          central: { baseUrl: "https://mlc-central.example.invalid" },
          device: { publicId: "mlc-device-001" },
        },
      }),
    },
  }));
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => close(upstream));

  const gateway = http.createServer(createToolProxy({
    targets: { "/mlc-agent": { host: "127.0.0.1", port: upstream.address().port } },
  }));
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => close(gateway));

  const response = await request(gateway, "/mlc-agent/config");
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    ok: true,
    projection: {
      schemaVersion: 1,
      revision: "c".repeat(64),
      configuration: {
        enabled: true,
        central: { baseUrl: "https://mlc-central.example.invalid" },
        device: { publicId: "mlc-device-001" },
      },
    },
  });
});
