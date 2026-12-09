function normalizeHexColor(input) {
  if (typeof input !== "string") return null;
  let s = input.trim().toLowerCase();
  if (!s) return null;
  if (/^[0-9a-f]{6}$/.test(s)) s = "#" + s;
  if (!/^#[0-9a-f]{6}$/.test(s)) return null;
  return s;
}

function parseSatLine(input) {
  const line = String(input || "").trim();
  if (!line) return null;

  let cursor = 0;
  while (cursor < line.length && !/\s/.test(line[cursor])) cursor += 1;

  const cmd = line.slice(0, cursor);
  const args = {};
  let status;

  while (cursor < line.length && /\s/.test(line[cursor])) cursor += 1;
  const statusStart = cursor;
  while (cursor < line.length && !/\s/.test(line[cursor])) cursor += 1;
  const firstToken = line.slice(statusStart, cursor);
  if (cmd === "PONG") {
    return {
      cmd,
      status: undefined,
      args,
      payload: line.slice(statusStart).trim(),
    };
  }
  if (firstToken === "OK" || firstToken === "ERROR") {
    status = firstToken;
  } else {
    cursor = statusStart;
  }

  while (cursor < line.length) {
    while (cursor < line.length && /\s/.test(line[cursor])) cursor += 1;
    if (cursor >= line.length) break;

    const keyStart = cursor;
    while (
      cursor < line.length &&
      line[cursor] !== "=" &&
      !/\s/.test(line[cursor])
    ) {
      cursor += 1;
    }
    if (line[cursor] !== "=") {
      throw new Error(`Champ Satellite invalide près de: ${line.slice(keyStart)}`);
    }

    const key = line.slice(keyStart, cursor);
    cursor += 1;

    if (line[cursor] === '"') {
      const valueStart = cursor;
      cursor += 1;
      let escaped = false;
      while (cursor < line.length) {
        const character = line[cursor];
        if (character === '"' && !escaped) break;
        if (character === "\\" && !escaped) escaped = true;
        else escaped = false;
        cursor += 1;
      }
      if (cursor >= line.length || line[cursor] !== '"') {
        throw new Error(`Valeur Satellite entre guillemets non terminée: ${key}`);
      }
      args[key] = JSON.parse(line.slice(valueStart, cursor + 1));
      cursor += 1;
    } else {
      const valueStart = cursor;
      while (cursor < line.length && !/\s/.test(line[cursor])) cursor += 1;
      args[key] = line.slice(valueStart, cursor);
    }
  }

  return { cmd, status, args };
}

function getKeyStateKey(project) {
  const v = project?.keyStateKey;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

function findPageIdBySyncColor(project, colorHex, getAllPages) {
  const target = normalizeHexColor(colorHex);
  if (!target) return null;

  for (const page of getAllPages(project)) {
    const c = normalizeHexColor(page?.syncColor);
    if (c && c === target) return page.id || null;
  }
  return null;
}

module.exports = {
  normalizeHexColor,
  parseSatLine,
  getKeyStateKey,
  findPageIdBySyncColor,
};
