"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function writeFileAtomicSync(filePath, data, encoding = "utf8") {
  const directory = path.dirname(filePath);
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );

  try {
    fs.writeFileSync(temporaryPath, data, { encoding, mode: 0o600 });
    if (process.platform !== "win32") {
      const descriptor = fs.openSync(temporaryPath, "r");
      try {
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
    }
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

function writeJsonAtomicSync(filePath, value) {
  writeFileAtomicSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

module.exports = { writeFileAtomicSync, writeJsonAtomicSync };
