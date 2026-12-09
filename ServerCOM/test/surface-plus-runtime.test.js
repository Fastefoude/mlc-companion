"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createRuntimeController } = require("../tools/surface-plus/lib/runtime-controller");

function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.killed = false;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.signals = [];
  child.kill = (signal = "SIGTERM") => {
    child.killed = true;
    child.signals.push(signal);
    return true;
  };
  return child;
}

test("Surface Plus attend la sortie de l’ancien runtime avant d’en démarrer un nouveau", async () => {
  const children = [];
  const controller = createRuntimeController({
    spawnImpl: () => {
      const child = fakeChild(children.length + 1);
      children.push(child);
      return child;
    },
    scriptPath: "runtime.py",
    configPath: "profile.json",
    fileExists: () => true,
    graceMs: 1000,
  });

  assert.equal(controller.start().pid, 1);
  const restartPromise = controller.restart();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(children.length, 1);
  children[0].emit("exit", 0, "SIGTERM");
  const restarted = await restartPromise;
  assert.equal(restarted.pid, 2);
  assert.equal(controller.status().pid, 2);

  children[0].emit("exit", 0, null);
  assert.equal(controller.status().pid, 2);
});

test("Surface Plus force SIGKILL si le runtime ignore SIGTERM", async () => {
  const children = [];
  const controller = createRuntimeController({
    spawnImpl: () => {
      const child = fakeChild(42);
      children.push(child);
      return child;
    },
    scriptPath: "runtime.py",
    configPath: "profile.json",
    fileExists: () => true,
    graceMs: 10,
  });

  controller.start();
  const stopPromise = controller.stop();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(children[0].signals, ["SIGTERM", "SIGKILL"]);
  children[0].emit("exit", null, "SIGKILL");
  await stopPromise;
  assert.equal(controller.status().running, false);
});

test("Surface Plus termine le stop en échec borné si aucun événement exit n’arrive", async () => {
  const child = fakeChild(77);
  const controller = createRuntimeController({
    spawnImpl: () => child,
    scriptPath: "runtime.py",
    configPath: "profile.json",
    fileExists: () => true,
    graceMs: 5,
  });

  controller.start();
  const result = await Promise.race([
    controller.stop(),
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 30)),
  ]);
  assert.notEqual(result, "timeout");
  assert.equal(result.ok, false);
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(controller.status().running, true);
});

test("Surface Plus libère le runtime après une erreur de spawn", async () => {
  const child = fakeChild(undefined);
  const controller = createRuntimeController({
    spawnImpl: () => child,
    scriptPath: "runtime.py",
    configPath: "profile.json",
    fileExists: () => true,
    graceMs: 5,
  });

  controller.start();
  child.emit("error", new Error("spawn python3 ENOENT"));

  assert.deepEqual(controller.status(), {
    running: false,
    pid: null,
    lastExit: null,
    lastError: "spawn python3 ENOENT",
  });
  assert.deepEqual(await controller.stop(), { ok: true, alreadyStopped: true });
});
