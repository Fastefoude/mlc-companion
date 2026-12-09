"use strict";

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  throw error;
}

function sanitizeProtocolText(field, value) {
  const text = String(value).trim();
  if (text.length > 256 || /[\x00-\x1f\x7f"]/.test(text)) {
    invalid(`Champ ${field} invalide`);
  }
  return text;
}

function sanitizeSatPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    invalid("Champ sat_port invalide");
  }
  return port;
}

function sanitizeMapping(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid("Champ mapping invalide");
  }
  const entries = Object.entries(value);
  if (entries.length > 4096) invalid("Champ mapping invalide: trop d’entrées");

  const mapping = {};
  for (const [event, rawAction] of entries) {
    if (!event || event.length > 128 || /[\x00-\x1f\x7f]/.test(event)) {
      invalid("Champ mapping invalide: événement");
    }
    if (!rawAction || typeof rawAction !== "object" || Array.isArray(rawAction)) {
      invalid(`Champ mapping invalide: action ${event}`);
    }
    const key = rawAction.key;
    if (!Number.isInteger(key) || key < 0 || key > 4095) {
      invalid(`Champ mapping invalide: key ${event}`);
    }
    const type = rawAction.type === undefined ? "press" : rawAction.type;
    if (type !== "press" && type !== "rotate") {
      invalid(`Champ mapping invalide: type ${event}`);
    }
    if (type === "rotate") {
      const direction = rawAction.direction === undefined ? 1 : rawAction.direction;
      if (direction !== -1 && direction !== 1) {
        invalid(`Champ mapping invalide: direction ${event}`);
      }
      mapping[event] = { key, type, direction };
    } else {
      const pressed = rawAction.pressed === undefined ? true : rawAction.pressed;
      if (typeof pressed !== "boolean") {
        invalid(`Champ mapping invalide: pressed ${event}`);
      }
      mapping[event] = { key, type, pressed };
    }
  }
  return mapping;
}

module.exports = { sanitizeProtocolText, sanitizeSatPort, sanitizeMapping };
