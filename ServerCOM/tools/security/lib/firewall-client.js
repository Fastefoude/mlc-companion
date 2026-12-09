"use strict";

const { spawn } = require("node:child_process");

const ALLOWED_ACTIONS = new Set(["interface-control", "add-rule", "delete-rule", "set-base-policy", "status", "rules"]);

function invokeHelper(action, payload, options = {}) {
  if (!ALLOWED_ACTIONS.has(action)) {
    const error = new Error(`Action firewall interdite : ${action}`);
    error.code = "FIREWALL_ACTION_FORBIDDEN";
    return Promise.reject(error);
  }

  const spawnImpl = options.spawnImpl || spawn;
  const sudoPath = options.sudoPath || "/usr/bin/sudo";
  const helperPath = options.helperPath || "/usr/local/sbin/mlc-firewallctl";
  const timeoutMs = options.timeoutMs || 30000;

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
        const error = new Error("Délai du helper firewall dépassé");
        error.code = "FIREWALL_HELPER_TIMEOUT";
        reject(error);
      });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1024 * 1024) child.kill("SIGKILL");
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
          const error = new Error("Réponse invalide du helper firewall");
          error.code = "FIREWALL_HELPER_RESPONSE_INVALID";
          reject(error);
          return;
        }
        if (code !== 0 || result.ok !== true) {
          const error = new Error(result.error?.message || stderr || `Helper exit ${code}`);
          error.code = result.error?.code || "FIREWALL_HELPER_FAILED";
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

function createFirewallClient(options = {}) {
  const invoke = options.invoke || ((action, payload) => invokeHelper(action, payload, options));
  return {
    getStatus: () => invoke("status", {}),
    getRules: () => invoke("rules", {}),
    setInterfaceControl: (interfaceName, action) => invoke("interface-control", { interfaceName, action }),
    addRule: (payload) => invoke("add-rule", payload),
    deleteRule: (ruleId) => invoke("delete-rule", { ruleId: String(ruleId) }),
    setBasePolicy: () => invoke("set-base-policy", { mode: "full-open" }),
  };
}

module.exports = { ALLOWED_ACTIONS, createFirewallClient, invokeHelper };
