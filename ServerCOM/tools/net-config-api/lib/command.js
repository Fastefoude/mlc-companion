"use strict";

const { execFile } = require("node:child_process");

function runFile(file, args = [], options = {}) {
  if (typeof file !== "string" || !Array.isArray(args)) {
    return Promise.reject(new TypeError("file et args sont requis"));
  }

  const timeout = options.timeout ?? 5000;
  const maxBuffer = options.maxBuffer ?? 1024 * 1024;

  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        timeout,
        maxBuffer,
        windowsHide: true,
        env: options.env || process.env,
        cwd: options.cwd,
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = String(stdout || "");
          error.stderr = String(stderr || "");
          reject(error);
          return;
        }

        resolve({
          code: 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        });
      }
    );
  });
}

async function runJson(file, args = [], options = {}) {
  const result = await runFile(file, args, options);
  return { ...result, value: JSON.parse(result.stdout || "null") };
}

module.exports = { runFile, runJson };
