"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const childProcess = require("node:child_process");

const modulePath = require.resolve("../../../src/processes/startTools");

test("startTools lance Companion Module Manager depuis tools sur le port 3130", (t) => {
  const originalFork = childProcess.fork;
  const calls = [];
  childProcess.fork = (scriptPath, args, options) => {
    calls.push({ scriptPath, args, options });
    return { on() {} };
  };
  t.after(() => {
    childProcess.fork = originalFork;
    delete require.cache[modulePath];
  });
  delete require.cache[modulePath];

  const { startTools } = require(modulePath);
  const baseDir = path.join("C:", "ServerCOM");
  startTools(baseDir, {});

  const call = calls.find((entry) => entry.scriptPath.endsWith(path.join("tools", "companion-module-manager", "server.js")));
  assert.ok(call, "Companion Module Manager doit être lancé depuis tools");
  assert.equal(call.options.env.MODULE_MANAGER_PORT, "3130");
});
