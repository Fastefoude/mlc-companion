"use strict";

const fs = require("node:fs");
const { spawn } = require("node:child_process");

function createRuntimeController({
  spawnImpl = spawn,
  pythonCmd = process.platform === "win32" ? "python" : "python3",
  scriptPath,
  configPath,
  fileExists = fs.existsSync,
  pushLog = () => {},
  graceMs = 2000,
} = {}) {
  let runtime = null;
  let lastExit = null;
  let lastError = null;
  let transition = Promise.resolve();

  function start() {
    if (runtime) {
      return { ok: true, alreadyRunning: true, pid: runtime.pid };
    }
    if (!fileExists(scriptPath)) {
      lastError = `Script introuvable: ${scriptPath}`;
      pushLog(lastError);
      return { ok: false, error: lastError };
    }

    lastExit = null;
    lastError = null;
    const child = spawnImpl(pythonCmd, ["-u", scriptPath], {
      cwd: require("node:path").dirname(scriptPath),
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        PICO_COMPANION_CONFIG: configPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    runtime = child;
    pushLog(`runtime started pid=${child.pid}`);
    child.stdout?.on("data", (chunk) => pushLog(chunk.toString()));
    child.stderr?.on("data", (chunk) => pushLog(chunk.toString()));
    child.on("error", (error) => {
      lastError = error.message;
      pushLog(`runtime error: ${error.message}`);
      if (runtime === child) runtime = null;
    });
    child.on("exit", (code, signal) => {
      lastExit = { code, signal, at: Date.now() };
      pushLog(`runtime exited code=${code} signal=${signal || ""}`);
      if (runtime === child) runtime = null;
    });
    return { ok: true, pid: child.pid };
  }

  function stopCurrent() {
    const child = runtime;
    if (!child) return Promise.resolve({ ok: true, alreadyStopped: true });

    return new Promise((resolve) => {
      let settled = false;
      let termTimer = null;
      let forceTimer = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(termTimer);
        clearTimeout(forceTimer);
        if (runtime === child) runtime = null;
        resolve({ ok: true, pid: child.pid });
      };
      const failBounded = () => {
        if (settled) return;
        settled = true;
        clearTimeout(termTimer);
        clearTimeout(forceTimer);
        lastError = `Runtime pid=${child.pid} sans événement exit après SIGKILL`;
        pushLog(lastError);
        resolve({ ok: false, pid: child.pid, error: lastError });
      };
      child.once("exit", finish);
      child.kill("SIGTERM");
      termTimer = setTimeout(() => {
        if (settled) return;
        child.kill("SIGKILL");
        if (!settled) forceTimer = setTimeout(failBounded, graceMs);
      }, graceMs);
    });
  }

  function serialize(operation) {
    const result = transition.then(operation, operation);
    transition = result.catch(() => {});
    return result;
  }

  function stop() {
    return serialize(stopCurrent);
  }

  function restart() {
    return serialize(async () => {
      const stopped = await stopCurrent();
      if (!stopped.ok) return stopped;
      return start();
    });
  }

  function status() {
    return {
      running: Boolean(runtime),
      pid: runtime?.pid || null,
      lastExit,
      lastError,
    };
  }

  return { start, stop, restart, status };
}

module.exports = { createRuntimeController };
