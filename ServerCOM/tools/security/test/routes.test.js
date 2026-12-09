"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSecurityApp } = require("../server");

test("POST firewall délègue la règle validée au client privilégié", async (t) => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const calls = [];
  const app = createSecurityApp({
    firewallClient: {
      addRule: async (payload) => {
        calls.push(payload);
        return { ok: true, action: "add-rule" };
      },
    },
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/firewall/rule`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ interfaceName: "eth1", ip: "192.168.50.10", port: 22, proto: "tcp", action: "allow" }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ interfaceName: "eth1", ip: "192.168.50.10", port: 22, proto: "tcp", action: "allow" }]);
});
