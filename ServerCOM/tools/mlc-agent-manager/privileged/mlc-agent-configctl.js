#!/usr/bin/node
"use strict";

const fs = require("node:fs");
const { createMlcAgentConfigPrivilegedHelper } = require("./privileged-helper");

const ACTIONS = new Set(["read-projection", "update-configuration", "install-bootstrap", "verify-reboot-token", "verify-realtime-variables-token"]);

function emit(payload, code) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exitCode = code;
}

function readPayload() {
  const chunks = [];
  let total = 0;
  const buffer = Buffer.allocUnsafe(4096);
  for (;;) {
    const count = fs.readSync(0, buffer, 0, buffer.length, null);
    if (count === 0) break;
    total += count;
    if (total > 64 * 1024) throw new Error("INVALID");
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const payload = raw.length === 0 ? {} : JSON.parse(raw);
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) throw new Error("INVALID");
  return payload;
}

try {
  const action = process.argv[2];
  if (process.getuid?.() !== 0 || process.argv.length !== 3 || !ACTIONS.has(action)) {
    throw new Error("INVALID");
  }
  const result = createMlcAgentConfigPrivilegedHelper().execute({ action, payload: readPayload() });
  emit(result, 0);
} catch {
  emit({ ok: false, error: { code: "MLC_AGENT_CONFIG_UNAVAILABLE" } }, 1);
}
