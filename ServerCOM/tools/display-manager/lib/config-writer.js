"use strict";

const { parseAutostart, createConfigError } = require("./config-parser");

function buildRotationLine(outputName, rotation) {
  return `wlr-randr --output ${outputName} --transform ${rotation}`;
}

function buildSwayidleBlock(outputName, rotation, timeoutSeconds) {
  const slash = "\\";
  return [
    "pkill swayidle 2>/dev/null || true",
    `swayidle -w ${slash}`,
    `  timeout ${timeoutSeconds} 'wlr-randr --output ${outputName} --off' ${slash}`,
    `  resume 'wlr-randr --output ${outputName} --on --transform ${rotation}' &`,
  ];
}

function trimEdgeBlankLines(lines) {
  const copy = [...lines];
  while (copy.length > 0 && copy[0] === "") copy.shift();
  while (copy.length > 0 && copy[copy.length - 1] === "") copy.pop();
  return copy;
}

function updateAutostartContent(text, updates) {
  const parsed = parseAutostart(text);
  const nextRotation = updates.rotation ?? parsed.rotation;
  const nextSleep = updates.sleep ?? {
    enabled: parsed.sleep.enabled,
    timeoutSeconds: parsed.sleep.timeoutSeconds,
  };

  if (![0, 90, 180, 270].includes(nextRotation)) {
    throw Object.assign(createConfigError("Rotation invalide"), { code: "DISPLAY_ROTATION_INVALID" });
  }

  const lines = [...parsed.lines];
  lines[parsed.blocks.rotation.lineIndex] = buildRotationLine(parsed.outputName, nextRotation);

  let withoutSleep = lines;
  if (parsed.blocks.swayidle) {
    withoutSleep = [...lines];
    withoutSleep.splice(
      parsed.blocks.swayidle.lineRange[0],
      parsed.blocks.swayidle.lineRange[1] - parsed.blocks.swayidle.lineRange[0] + 1
    );
  }

  let rotationIndex = parsed.blocks.rotation.lineIndex;
  if (parsed.blocks.swayidle && parsed.blocks.swayidle.lineRange[0] < rotationIndex) {
    rotationIndex -= parsed.blocks.swayidle.lineRange[1] - parsed.blocks.swayidle.lineRange[0] + 1;
  }

  const prefix = withoutSleep.slice(0, rotationIndex + 1);
  const suffix = trimEdgeBlankLines(withoutSleep.slice(rotationIndex + 1));
  const nextLines = [...prefix];

  if (nextSleep.enabled) {
    const timeoutSeconds = Number(nextSleep.timeoutSeconds);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
      const error = new Error("Durée de veille invalide");
      error.code = "DISPLAY_SLEEP_INVALID";
      throw error;
    }
    nextLines.push("");
    nextLines.push(...buildSwayidleBlock(parsed.outputName, nextRotation, timeoutSeconds));
  }

  if (suffix.length > 0) {
    nextLines.push("");
    nextLines.push(...suffix);
  }

  return nextLines.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}

module.exports = { buildRotationLine, buildSwayidleBlock, updateAutostartContent };
