// utils.js

export function pickHex(v, fallback) {
  return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
}

export function normalizeAssetPath(p) {
  if (typeof p !== "string") return "";
  const s = p.trim();
  if (!s) return "";

  if (s.startsWith("/img/")) return s;
  if (s.startsWith("img/")) return "/" + s;
  if (s.startsWith("./img/")) return s.replace("./", "/");

  return s;
}

export function snapToGrid(value, gridEnabled, gridSize) {
  if (!gridEnabled) return value;
  return Math.round(value / gridSize) * gridSize;
}

export function clamp(value, min, max) {
  let v = Number(value);
  if (Number.isNaN(v)) v = min;
  if (v < min) v = min;
  if (v > max) v = max;
  return v;
}
