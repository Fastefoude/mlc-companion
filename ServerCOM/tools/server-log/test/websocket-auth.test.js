"use strict";

const http = require("node:http");
const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { attachServerLogWebSocket } = require("../app");

test("Server Log refuse une connexion WebSocket sans session", async (t) => {
  const server = http.createServer();
  attachServerLogWebSocket(server, {
    journalHub: { listLogSources: () => [], resolveLogSource: () => null },
    validateToken: async () => ({ valid: false }),
  });
  server.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  await new Promise((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    client.on("unexpected-response", (_request, response) => {
      assert.equal(response.statusCode, 401);
      resolve();
    });
    client.on("error", reject);
  });
});
