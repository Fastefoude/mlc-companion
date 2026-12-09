"use strict";

const path = require("node:path");

function normalizeAbsolutePath(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${name} doit être un chemin non vide`);
  }
  return path.resolve(value);
}

function createRuntimePaths({ codeRoot, stateRoot }) {
  const normalizedCodeRoot = normalizeAbsolutePath(codeRoot, "codeRoot");
  const normalizedStateRoot = normalizeAbsolutePath(stateRoot, "stateRoot");

  if (
    normalizedStateRoot === normalizedCodeRoot ||
    normalizedStateRoot.startsWith(`${normalizedCodeRoot}${path.sep}`)
  ) {
    throw new Error("stateRoot ne doit pas être situé dans le code livré");
  }

  return {
    stateRoot: normalizedStateRoot,
    configPath: path.join(normalizedStateRoot, "config.json"),
    projectPath: path.join(normalizedStateRoot, "project.json"),
    assetsDir: path.join(normalizedStateRoot, "assets"),
    surfacePlusConfigPath: path.join(normalizedStateRoot, "surface-plus.config.json"),
  };
}

function resolveRuntimePaths(codeRoot, environment = process.env) {
  const normalizedCodeRoot = normalizeAbsolutePath(codeRoot, "codeRoot");
  const configuredStateRoot = environment.SERVERCOM_STATE_DIR;

  if (!configuredStateRoot) {
    return {
      stateRoot: null,
      configPath: path.join(normalizedCodeRoot, "config.json"),
      projectPath: path.join(normalizedCodeRoot, "project.json"),
      assetsDir: path.join(normalizedCodeRoot, "public", "img"),
      surfacePlusConfigPath: path.join(
        normalizedCodeRoot,
        "tools",
        "surface-plus",
        "surface-plus.config.json"
      ),
    };
  }

  return createRuntimePaths({
    codeRoot: normalizedCodeRoot,
    stateRoot: configuredStateRoot,
  });
}

module.exports = { createRuntimePaths, resolveRuntimePaths };
