"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSecurityApp, parseRules } = require("../server");

test("parseRules conserve l'interface UFW pour rendre les actions de suppression", () => {
  assert.deepEqual(
    parseRules("[ 3] 65535/tcp DENY IN Anywhere on eth1\n"),
    [{ id: "3", interface: "eth1", raw: "65535/tcp DENY IN Anywhere on eth1", action: "deny" }]
  );
});

test("GET firewall/interfaces expose les interfaces Linux résolues", async (t) => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const app = createSecurityApp({
    firewallClient: {},
    networkInterfaceProvider: async () => [{ ifname: "eth0", role: "controlLan", label: "LAN contrôle (eth0)" }],
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/firewall/interfaces`);

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).interfaces, [{ ifname: "eth0", role: "controlLan", label: "LAN contrôle (eth0)" }]);
});

test("GET firewall/status expose l'état UFW réellement renvoyé par le helper", async (t) => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const app = createSecurityApp({
    firewallClient: { getStatus: async () => ({ output: "Status: inactive\n" }) },
    networkInterfaceProvider: async () => [],
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/firewall/status`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, status: "inactive", output: "Status: inactive\n" });
});

test("POST firewall/base-policy délègue la politique full open au client borné", async (t) => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  let calls = 0;
  const app = createSecurityApp({
    firewallClient: {
      setBasePolicy: async () => {
        calls += 1;
        return { output: "Rules updated" };
      },
    },
    networkInterfaceProvider: async () => [],
  });
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/firewall/base-policy`, { method: "POST" });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, output: "Rules updated" });
  assert.equal(calls, 1);
});
