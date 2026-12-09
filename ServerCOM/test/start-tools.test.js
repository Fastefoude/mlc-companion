"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { startTools } = require("../src/processes/startTools");

function fakeChild() {
  const child = new EventEmitter();
  child.killedWith = [];
  child.kill = (signal) => child.killedWith.push(signal);
  return child;
}

test("startTools attend les enfants puis force SIGKILL après le délai", async () => {
  const children = [];
  const controller = startTools("C:/servercom", {}, {
    forkImpl: () => {
      const child = fakeChild();
      const originalKill = child.kill;
      child.kill = (signal) => {
        originalKill(signal);
        if (signal === "SIGKILL") setImmediate(() => child.emit("exit", null, "SIGKILL"));
      };
      children.push(child);
      return child;
    },
    shutdownGraceMs: 10,
    onUnexpectedExit: () => assert.fail("sortie inattendue pendant stop"),
  });

  assert.equal(controller.children.length, 7);
  await controller.stop();
  for (const child of children) assert.deepEqual(child.killedWith, ["SIGTERM", "SIGKILL"]);
});

test("startTools signale un échec borné si un enfant n’émet jamais exit", async () => {
  const children = [];
  const controller = startTools("C:/servercom", {}, {
    forkImpl: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    shutdownGraceMs: 5,
  });

  await assert.rejects(controller.stop(), /sans événement exit/);
  for (const child of children) assert.deepEqual(child.killedWith, ["SIGTERM", "SIGKILL"]);
});

test("startTools transmet à Surface Plus le script Python réellement livré", () => {
  const launches = [];
  const baseDir = path.resolve(__dirname, "..");
  startTools(baseDir, {}, {
    forkImpl: (script, args, options) => {
      launches.push({ script, env: options.env });
      return fakeChild();
    },
  });
  const surface = launches.find((launch) => launch.script.endsWith("tools\\surface-plus\\server.js"));
  assert.ok(surface);
  assert.equal(surface.env.SURFACE_PLUS_SCRIPT, path.join(baseDir, "surface_plus", "pico_companion_surface_bootfix_full.py"));
  assert.equal(fs.existsSync(surface.env.SURFACE_PLUS_SCRIPT), true);
});

test("startTools lance mlc-agent-manager seulement sur le loopback 3160", () => {
  const launches = [];
  startTools("C:/servercom", {}, {
    forkImpl: (script, _args, options) => {
      launches.push({ script, env: options.env });
      return fakeChild();
    },
  });

  const tool = launches.find((launch) => launch.script.endsWith("tools\\mlc-agent-manager\\server.js"));
  assert.ok(tool);
  assert.equal(tool.env.MLC_AGENT_MANAGER_HOST, "127.0.0.1");
  assert.equal(tool.env.MLC_AGENT_MANAGER_PORT, "3160");
});

test("startTools signale la sortie inattendue d’un tool", () => {
  const children = [];
  const failures = [];
  startTools("C:/servercom", {}, {
    forkImpl: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    onUnexpectedExit: (label, code) => failures.push({ label, code }),
  });

  children[0].emit("exit", 2);
  assert.deepEqual(failures, [{ label: "net-config-api", code: 2 }]);
});

test("startTools gère une erreur asynchrone de fork sans événement non traité", () => {
  const children = [];
  const failures = [];
  startTools("C:/servercom", {}, {
    forkImpl: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    onUnexpectedExit: (label, code, error) => failures.push({ label, code, message: error?.message }),
  });

  children[0].emit("error", new Error("spawn ENOENT"));
  assert.deepEqual(failures, [{ label: "net-config-api", code: null, message: "spawn ENOENT" }]);
});
