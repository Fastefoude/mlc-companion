"use strict";

const { spawn } = require("node:child_process");

const READ_ACTION = "read-projection";
const UPDATE_ACTION = "update-configuration";
const INSTALL_BOOTSTRAP_ACTION = "install-bootstrap";
const VERIFY_REBOOT_TOKEN_ACTION = "verify-reboot-token";
const VERIFY_REALTIME_VARIABLES_TOKEN_ACTION = "verify-realtime-variables-token";
const REBOOT_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MAX_OUTPUT_BYTES = 64 * 1024;

function rebootTokenUnavailable() {
  const error = new Error("MLC_REBOOT_TOKEN_UNAVAILABLE");
  error.code = "MLC_REBOOT_TOKEN_UNAVAILABLE";
  return error;
}

function unavailable() {
  const error = new Error("MLC_AGENT_CONFIG_UNAVAILABLE");
  error.code = "MLC_AGENT_CONFIG_UNAVAILABLE";
  return error;
}

function conflict(currentRevision) {
  const error = new Error("MLC_AGENT_CONFIG_CONFLICT");
  error.code = "MLC_AGENT_CONFIG_CONFLICT";
  error.currentRevision = currentRevision;
  return error;
}

function refusal(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function isRevision(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function isRestartSuccess(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  if (Object.keys(result).length !== 4) return false;
  if (result.status !== "ok" || result.verb !== "restart" || result.unit !== "mlc-agent.service") return false;
  if (typeof result.checkedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(result.checkedAt)) return false;
  const checkedAt = new Date(result.checkedAt);
  return !Number.isNaN(checkedAt.getTime()) && checkedAt.toISOString() === result.checkedAt;
}

function createMlcAgentConfigProjectionClient({
  spawnImpl = spawn,
  sudoPath = "/usr/bin/sudo",
  helperPath = "/usr/local/sbin/mlc-agent-configctl",
  timeoutMs = 5000,
} = {}) {
  const invoke = (action, payload, select = null) => new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(sudoPath, ["-n", helperPath, action], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      reject(unavailable());
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(unavailable()));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (Buffer.byteLength(stdout) > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finish(() => reject(unavailable()));
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", () => finish(() => reject(unavailable())));
    child.on("close", (code) => finish(() => {
      if (code !== 0) return reject(unavailable());
      try {
        const result = JSON.parse(stdout);
        if (result?.ok === true && typeof select === "function") {
          const selected = select(result);
          return selected === undefined ? reject(unavailable()) : resolve(selected);
        }
        if (result?.ok === true && result.projection !== undefined) {
          return resolve({
            projection: result.projection,
            replaced: Array.isArray(result.replaced) ? result.replaced : [],
          });
        }
        if (result?.ok === false
          && result?.error?.code === "MLC_AGENT_CONFIG_CONFLICT"
          && isRevision(result.error.currentRevision)) {
          return reject(conflict(result.error.currentRevision));
        }
        if (result?.ok === false
          && result?.error?.code === "MLC_REBOOT_TOKEN_UNAVAILABLE") {
          return reject(rebootTokenUnavailable());
        }
        if (result?.ok === false
          && (result?.error?.code === "MLC_AGENT_BOOTSTRAP_PRESENT"
            || result?.error?.code === "MLC_AGENT_ALREADY_ENROLLED"
            || result?.error?.code === "MLC_AGENT_ENROLLMENT_URL_MISMATCH")) {
          return reject(refusal(result.error.code));
        }
        return reject(unavailable());
      } catch {
        return reject(unavailable());
      }
    }));
    child.stdin.end(JSON.stringify(payload));
  });

  return {
    readProjection() {
      return invoke(READ_ACTION, {}).then((result) => result.projection);
    },
    updateConfiguration(mutation) {
      return invoke(UPDATE_ACTION, mutation).then((result) => result.projection);
    },
    /**
     * Dépose l'invitation d'enrôlement et active l'agent. Le code contient un
     * jeton à usage unique : il n'est jamais journalisé ni renvoyé au navigateur.
     * `confirm:true` autorise explicitement le remplacement d'un état existant.
     */
    installBootstrap({ host, port, code, confirm = false, rebootUrl = null } = {}) {
      if (typeof host !== "string" || typeof code !== "string"
        || !Number.isInteger(port) || typeof confirm !== "boolean"
        || code.length === 0 || code.length > 8 * 1024
        || (rebootUrl !== null && typeof rebootUrl !== "string")) {
        return Promise.reject(unavailable());
      }
      const payload = confirm === true ? { host, port, code, confirm: true } : { host, port, code };
      if (rebootUrl !== null) payload.rebooturl = rebootUrl;
      return invoke(INSTALL_BOOTSTRAP_ACTION, payload);
    },
    /**
     * Vérifie un jeton reboot présenté à ServerCOM. Le jeton n'est jamais
     * transmis en argument de commande (stdin du helper) et la comparaison
     * se fait en temps constant côté root. Résout `true`/`false` ; échoue avec
     * `MLC_REBOOT_TOKEN_UNAVAILABLE` si le fichier 0600 est absent/illisible.
     */
    verifyRebootToken(token) {
      if (typeof token !== "string" || !REBOOT_TOKEN_PATTERN.test(token)) {
        return Promise.resolve(false);
      }
      return invoke(
        VERIFY_REBOOT_TOKEN_ACTION,
        { token },
        (result) => (typeof result.accepted === "boolean" ? result.accepted : undefined),
      );
    },
    verifyRealtimeVariablesToken(token) {
      if (typeof token !== "string" || !REBOOT_TOKEN_PATTERN.test(token)) return Promise.resolve(false);
      return invoke(VERIFY_REALTIME_VARIABLES_TOKEN_ACTION, { token }, (result) => (typeof result.accepted === "boolean" ? result.accepted : undefined));
    },
    /**
     * Redémarre `mlc-agent.service` par le helper dédié : sous-verbe unique
     * `restart`, unité figée dans le helper, aucun argument libre, aucun
     * `systemctl` délégable. Sert à consommer l'invitation sans shell.
     */
    restartAgent() {
      return new Promise((resolve, reject) => {
        let child;
        try {
          child = spawnImpl(sudoPath, ["-n", "/usr/bin/node", "/usr/local/sbin/mlc-agent-servicectl.mjs", "restart"], {
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          });
        } catch {
          reject(unavailable());
          return;
        }
        let stdout = "";
        let settled = false;
        const finish = (callback) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          callback();
        };
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          finish(() => reject(unavailable()));
        }, timeoutMs);
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
          if (Buffer.byteLength(stdout) > MAX_OUTPUT_BYTES) {
            child.kill("SIGKILL");
            finish(() => reject(unavailable()));
          }
        });
        child.stderr.on("data", () => {});
        child.on("error", () => finish(() => reject(unavailable())));
        child.on("close", (code) => finish(() => {
          if (code !== 0) return reject(unavailable());
          try {
            const result = JSON.parse(stdout);
            if (isRestartSuccess(result)) return resolve({ restarted: true });
          } catch {
            return reject(unavailable());
          }
          return reject(unavailable());
        }));
      });
    },
  };
}

module.exports = { createMlcAgentConfigProjectionClient };
