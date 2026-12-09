"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseAutostart } = require("./config-parser");
const { updateAutostartContent } = require("./config-writer");
const { updateRcXmlContent } = require("./touch-config");

const ALLOWED_SLEEP_MINUTES = new Set([1, 5, 10, 15]);

function buildStatus(parsed) {
  return {
    ok: true,
    display: {
      outputName: parsed.outputName,
      detectedOutputs: [parsed.outputName],
      rotation: parsed.rotation,
      rotationSource: "autostart",
      touch: {
        alignedWithRotation: true,
        targetDevice: "touch",
        source: "labwc-rc.xml",
      },
      sleep: {
        enabled: parsed.sleep.enabled,
        timeoutSeconds: parsed.sleep.timeoutSeconds,
        timeoutMinutes: parsed.sleep.timeoutMinutes,
        resumeRestoresTransform: parsed.sleep.resumeRestoresTransform,
        source: parsed.sleep.source,
      },
    },
    warnings: parsed.warnings || [],
  };
}

async function defaultReadFile(filePath) {
  return fs.promises.readFile(filePath, "utf8");
}

async function defaultWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.display-manager-${process.pid}-${Date.now()}.tmp`);
  await fs.promises.writeFile(tempPath, content, "utf8");
  await fs.promises.rename(tempPath, filePath);
}

function createAutostartProvider({
  autostartPath,
  rcXmlPath,
  readFile = defaultReadFile,
  writeFile = defaultWriteFile,
}) {
  if (!autostartPath) throw new TypeError("autostartPath requis");
  if (!rcXmlPath) throw new TypeError("rcXmlPath requis");

  async function readParsed() {
    const text = await readFile(autostartPath);
    return parseAutostart(text);
  }

  async function readConfig() {
    return buildStatus(await readParsed());
  }

  async function updateRotation({ rotation }) {
    if (![0, 90, 180, 270].includes(rotation)) {
      const error = new Error("Rotation invalide");
      error.code = "DISPLAY_ROTATION_INVALID";
      throw error;
    }

    const currentAutostartText = await readFile(autostartPath);
    const nextAutostartText = updateAutostartContent(currentAutostartText, { rotation });
    const parsed = parseAutostart(nextAutostartText);

    const currentRcXmlText = await readFile(rcXmlPath);
    const nextRcXmlText = updateRcXmlContent(currentRcXmlText, { rotation });

    await writeFile(autostartPath, nextAutostartText);
    await writeFile(rcXmlPath, nextRcXmlText);

    return {
      ok: true,
      applied: false,
      requiresKioskRestart: true,
      ...buildStatus(parsed),
    };
  }

  async function updateSleep({ enabled, timeoutMinutes = null }) {
    if (typeof enabled !== "boolean") {
      const error = new Error("enabled requis");
      error.code = "DISPLAY_SLEEP_INVALID";
      throw error;
    }
    if (enabled && !ALLOWED_SLEEP_MINUTES.has(timeoutMinutes)) {
      const error = new Error("Durée de veille invalide");
      error.code = "DISPLAY_SLEEP_INVALID";
      throw error;
    }
    const currentText = await readFile(autostartPath);
    const nextText = updateAutostartContent(currentText, {
      sleep: {
        enabled,
        timeoutSeconds: enabled ? timeoutMinutes * 60 : null,
      },
    });
    await writeFile(autostartPath, nextText);
    const parsed = parseAutostart(nextText);
    return {
      ok: true,
      applied: false,
      requiresKioskRestart: true,
      ...buildStatus(parsed),
    };
  }

  return { readConfig, updateRotation, updateSleep };
}

module.exports = { createAutostartProvider, ALLOWED_SLEEP_MINUTES };
