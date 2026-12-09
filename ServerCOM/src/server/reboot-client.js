"use strict";

const { spawn } = require("node:child_process");

function helperError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function invokeRebootHelper(options = {}) {
  const spawnImpl = options.spawnImpl || spawn;
  const sudoPath = options.sudoPath || "/usr/bin/sudo";
  const helperPath = options.helperPath || "/usr/local/sbin/mlc-rebootctl";
  const timeoutMs = options.timeoutMs || 5000;

  return new Promise((resolve, reject) => {
    const child = spawnImpl(sudoPath, ["-n", helperPath], {
      stdio: ["ignore", "pipe", "pipe"],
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
      finish(() => reject(helperError("REBOOT_HELPER_UNAVAILABLE", "Délai du helper de reboot dépassé")));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 16 * 1024) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", () => finish(() => reject(helperError("REBOOT_HELPER_UNAVAILABLE", "Helper de reboot indisponible"))));
    child.on("close", (code) => {
      finish(() => {
        let result;
        try {
          result = JSON.parse(stdout || "{}");
        } catch (_error) {
          reject(helperError("REBOOT_HELPER_RESPONSE_INVALID", "Réponse invalide du helper de reboot"));
          return;
        }
        if (code !== 0 || result.ok !== true || result.accepted !== true) {
          reject(helperError("REBOOT_REQUEST_FAILED", result.error?.message || stderr || "Demande de reboot refusée"));
          return;
        }
        resolve(result);
      });
    });
  });
}

function createRebootClient(options = {}) {
  const invoke = options.invoke || (() => invokeRebootHelper(options));
  return {
    requestReboot: () => invoke(),
  };
}

module.exports = { createRebootClient, invokeRebootHelper };
