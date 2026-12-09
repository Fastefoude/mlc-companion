"use strict";

const { spawn } = require("node:child_process");

const ALLOWED_ACTIONS = new Set([
  "wifi-enable",
  "wifi-disable",
  "wifi-config",
  "wifi-status",
  "wired-config",
]);

function invokeHelper(action, payload, options = {}) {
  const helper = options.helper || "/usr/local/sbin/mlc-networkctl";
  const timeoutMs = options.timeoutMs || 30000;

  return new Promise((resolve, reject) => {
    const child = spawn("sudo", ["-n", helper, action], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(stdout || "{}");
        if (code !== 0 || !result.ok) {
          const error = new Error(result?.error?.message || stderr || `Helper exit ${code}`);
          error.code = result?.error?.code || "PRIVILEGED_HELPER_FAILED";
          error.result = result;
          reject(error);
          return;
        }
        resolve(result);
      } catch (error) {
        error.code = "PRIVILEGED_HELPER_INVALID_RESPONSE";
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(payload || {}));
  });
}

function createPrivilegedClient(options = {}) {
  const invoke = options.invoke || ((action, payload) => invokeHelper(action, payload, options));
  return {
    async run(action, payload = {}) {
      if (!ALLOWED_ACTIONS.has(action)) {
        const error = new Error(`Action privilégiée interdite : ${action}`);
        error.code = "PRIVILEGED_ACTION_FORBIDDEN";
        throw error;
      }
      return invoke(action, payload);
    },
  };
}

module.exports = { ALLOWED_ACTIONS, createPrivilegedClient, invokeHelper };
