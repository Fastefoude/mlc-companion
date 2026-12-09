"use strict";

const { spawn } = require("node:child_process");

const ALLOWED_ACTIONS = new Set(["list", "import", "export", "quarantine"]);

function invokeHelper(action, payload, options = {}) {
  if (!ALLOWED_ACTIONS.has(action)) {
    const error = new Error(`Action privilégiée interdite : ${action}`);
    error.code = "PRIVILEGED_ACTION_FORBIDDEN";
    return Promise.reject(error);
  }

  const spawnImpl = options.spawnImpl || spawn;
  const sudoPath = options.sudoPath || "/usr/bin/sudo";
  const helperPath = options.helperPath || "/usr/local/sbin/mlc-modulectl";
  const timeoutMs = options.timeoutMs || 120000;

  return new Promise((resolve, reject) => {
    const child = spawnImpl(sudoPath, ["-n", helperPath, action], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => {
        const error = new Error("Délai du helper de modules dépassé");
        error.code = "HELPER_TIMEOUT";
        reject(error);
      });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 4 * 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) => {
      finish(() => {
        let result;
        try {
          result = JSON.parse(stdout || "{}");
        } catch (_error) {
          const error = new Error("Réponse invalide du helper de modules");
          error.code = "HELPER_RESPONSE_INVALID";
          reject(error);
          return;
        }
        if (code !== 0 || !result.ok) {
          const error = new Error(result.error?.message || stderr || `Helper exit ${code}`);
          error.code = result.error?.code || "HELPER_FAILED";
          error.result = result;
          reject(error);
          return;
        }
        resolve(result);
      });
    });
    child.stdin.end(JSON.stringify(payload || {}));
  });
}

function createPrivilegedClient(options = {}) {
  const invoke = options.invoke || ((action, payload) => invokeHelper(action, payload, options));
  return {
    listModules: () => invoke("list", {}),
    importModule: (token) => invoke("import", { token }),
    exportModule: (moduleId) => invoke("export", { moduleId }),
    quarantineModule: (moduleId) => invoke("quarantine", { moduleId }),
  };
}

module.exports = { ALLOWED_ACTIONS, createPrivilegedClient, invokeHelper };
