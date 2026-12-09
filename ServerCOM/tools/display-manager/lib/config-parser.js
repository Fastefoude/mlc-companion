"use strict";

const ROTATION_PATTERN = /^\s*wlr-randr --output (\S+) --transform (0|90|180|270)\s*$/;

function createConfigError(message, details = []) {
  const error = new Error(message);
  error.code = "DISPLAY_CONFIG_INVALID";
  error.details = details;
  return error;
}

function normalizeText(text) {
  return String(text ?? "").replace(/\r\n/g, "\n");
}

function parseAutostart(text) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");

  const rotationMatches = [];
  for (const [index, line] of lines.entries()) {
    const match = line.match(ROTATION_PATTERN);
    if (match) {
      rotationMatches.push({ lineIndex: index, outputName: match[1], rotation: Number(match[2]) });
    }
  }

  if (rotationMatches.length !== 1) {
    throw createConfigError("Structure autostart non reconnue", [
      `rotation-lines=${rotationMatches.length}`,
    ]);
  }

  const rotationMatch = rotationMatches[0];
  const swayidleLines = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*swayidle\s+-w\b/.test(line)) swayidleLines.push(index);
  }
  if (swayidleLines.length > 1) {
    throw createConfigError("Plusieurs blocs swayidle détectés", [`swayidle-blocks=${swayidleLines.length}`]);
  }

  let sleep = {
    enabled: false,
    timeoutSeconds: null,
    timeoutMinutes: null,
    resumeRestoresTransform: false,
    source: "autostart",
  };
  let swayidleBlock = null;

  if (swayidleLines.length === 1) {
    const swayidleIndex = swayidleLines[0];
    const start = swayidleIndex > 0 && /^\s*pkill\s+swayidle\b/.test(lines[swayidleIndex - 1])
      ? swayidleIndex - 1
      : swayidleIndex;
    let end = swayidleIndex;
    while (end + 1 < lines.length && /^\s+/.test(lines[end + 1])) {
      end += 1;
    }

    const blockText = lines.slice(start, end + 1).join("\n");
    const timeoutMatch = blockText.match(/timeout\s+(\d+)\s+'wlr-randr --output (\S+) --off'/);
    const resumeMatch = blockText.match(/resume\s+'wlr-randr --output (\S+) --on(?: --transform (0|90|180|270))?'/);
    if (!timeoutMatch || !resumeMatch) {
      throw createConfigError("Bloc swayidle non reconnu");
    }

    sleep = {
      enabled: true,
      timeoutSeconds: Number(timeoutMatch[1]),
      timeoutMinutes: Number(timeoutMatch[1]) / 60,
      resumeRestoresTransform: Boolean(resumeMatch[2]),
      source: "autostart",
    };
    swayidleBlock = {
      lineRange: [start, end],
      outputName: timeoutMatch[2],
      resumeOutputName: resumeMatch[1],
      resumeRotation: resumeMatch[2] ? Number(resumeMatch[2]) : null,
      lines: lines.slice(start, end + 1),
    };
  }

  return {
    outputName: rotationMatch.outputName,
    rotation: rotationMatch.rotation,
    sleep,
    warnings: [],
    blocks: {
      rotation: {
        lineIndex: rotationMatch.lineIndex,
        line: lines[rotationMatch.lineIndex],
      },
      swayidle: swayidleBlock,
    },
    lines,
    raw: normalized,
  };
}

module.exports = { parseAutostart, createConfigError, ROTATION_PATTERN };
