"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const { resolveRuntimePaths } = require("../src/lib/runtime-paths");

test("resolveRuntimePaths conserve les chemins livrés sans SERVERCOM_STATE_DIR", () => {
  const codeRoot = path.resolve("C:/servercom");

  assert.deepEqual(resolveRuntimePaths(codeRoot, {}), {
    stateRoot: null,
    configPath: path.join(codeRoot, "config.json"),
    projectPath: path.join(codeRoot, "project.json"),
    assetsDir: path.join(codeRoot, "public", "img"),
    surfacePlusConfigPath: path.join(codeRoot, "tools", "surface-plus", "surface-plus.config.json"),
  });
});

test("resolveRuntimePaths bascule toutes les écritures persistantes hors du code livré", () => {
  const codeRoot = path.resolve("C:/servercom");
  const stateRoot = path.resolve("C:/var/lib/servercom");

  assert.deepEqual(resolveRuntimePaths(codeRoot, { SERVERCOM_STATE_DIR: stateRoot }), {
    stateRoot,
    configPath: path.join(stateRoot, "config.json"),
    projectPath: path.join(stateRoot, "project.json"),
    assetsDir: path.join(stateRoot, "assets"),
    surfacePlusConfigPath: path.join(stateRoot, "surface-plus.config.json"),
  });
});
