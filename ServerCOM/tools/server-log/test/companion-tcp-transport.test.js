"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { EventEmitter } = require("node:events");

const {
  createCompanionTcpTransport,
} = require("../lib/companion-tcp-transport");

test("transport envoie la commande exacte avec terminaison newline", async () => {
  let received = "";

  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      received += chunk;
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const transport = createCompanionTcpTransport({ host: "127.0.0.1", port, timeoutMs: 500 });
  await transport.publishVariable("servercom_health_cpu_percent", "34.5");

  await new Promise((resolve) => setTimeout(resolve, 20));
  server.close();

  assert.equal(received, "CUSTOM-VARIABLE servercom_health_cpu_percent SET-VALUE 34.5\n");
});

test("transport refuse un nom de variable hors namespace servercom_health_", async () => {
  const transport = createCompanionTcpTransport({ host: "127.0.0.1", port: 16759, timeoutMs: 100 });
  await assert.rejects(
    () => transport.publishVariable("bad_name", "1"),
    /COMPANION_VAR_NAME_INVALID/
  );
});

test("transport refuse une valeur contenant des caractères de contrôle", async () => {
  const transport = createCompanionTcpTransport({ host: "127.0.0.1", port: 16759, timeoutMs: 100 });
  await assert.rejects(
    () => transport.publishVariable("servercom_health_cpu_percent", "12\n34"),
    /COMPANION_VAR_VALUE_INVALID/
  );
});

test("transport remonte un timeout borné", async () => {
  const createConnection = () => {
    const fake = new EventEmitter();
    fake.setNoDelay = () => {};
    fake.write = () => {};
    fake.end = () => {};
    fake.destroy = () => {};
    return fake;
  };

  const transport = createCompanionTcpTransport({
    timeoutMs: 20,
    createConnection,
  });

  await assert.rejects(
    () => transport.publishVariable("servercom_health_cpu_percent", "1"),
    /COMPANION_TCP_TIMEOUT/
  );
});
