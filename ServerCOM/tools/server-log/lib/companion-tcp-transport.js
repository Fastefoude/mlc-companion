"use strict";

const net = require("node:net");

const VARIABLE_NAME_PATTERN = /^servercom_health_[a-z0-9_]+$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

function validateName(name) {
  if (typeof name !== "string" || !VARIABLE_NAME_PATTERN.test(name)) {
    const error = new Error("COMPANION_VAR_NAME_INVALID");
    error.code = "COMPANION_VAR_NAME_INVALID";
    throw error;
  }
}

function validateValue(value) {
  const normalized = String(value ?? "");
  if (CONTROL_CHAR_PATTERN.test(normalized)) {
    const error = new Error("COMPANION_VAR_VALUE_INVALID");
    error.code = "COMPANION_VAR_VALUE_INVALID";
    throw error;
  }
  return normalized;
}

function createCompanionTcpTransport(options = {}) {
  const host = options.host || "127.0.0.1";
  const port = Number(options.port || 16759);
  const timeoutMs = Number(options.timeoutMs || 800);
  const createConnection = options.createConnection || (() => net.createConnection({ host, port }));

  async function publishVariable(name, value) {
    validateName(name);
    const safeValue = validateValue(value);
    const command = `CUSTOM-VARIABLE ${name} SET-VALUE ${safeValue}\n`;

    return new Promise((resolve, reject) => {
      const socket = createConnection({ host, port });
      let done = false;

      const finish = (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          socket.end();
        } catch (_) {}
        try {
          socket.destroy();
        } catch (_) {}
        if (error) reject(error);
        else resolve();
      };

      const timer = setTimeout(() => {
        const error = new Error("COMPANION_TCP_TIMEOUT");
        error.code = "COMPANION_TCP_TIMEOUT";
        finish(error);
      }, timeoutMs);

      if (typeof socket.setNoDelay === "function") socket.setNoDelay(true);

      socket.once("error", (error) => {
        const wrapped = new Error(`COMPANION_TCP_ERROR: ${error.message}`);
        wrapped.code = "COMPANION_TCP_ERROR";
        finish(wrapped);
      });

      socket.once("connect", () => {
        socket.write(command, (error) => {
          if (error) {
            const wrapped = new Error(`COMPANION_TCP_WRITE_ERROR: ${error.message}`);
            wrapped.code = "COMPANION_TCP_WRITE_ERROR";
            finish(wrapped);
            return;
          }
          finish(null);
        });
      });
    });
  }

  return {
    publishVariable,
  };
}

module.exports = {
  createCompanionTcpTransport,
  validateName,
  validateValue,
};
