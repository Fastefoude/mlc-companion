const path = require("path");
const fs = require("fs");
const os = require("os");
const express = require("express");
const { createSecurityAuthMiddleware } = require("../auth/lib/security-auth");
const { writeJsonAtomicSync } = require("../../src/lib/atomic-write");
const { createRuntimeController } = require("./lib/runtime-controller");
const { sanitizeProtocolText, sanitizeSatPort, sanitizeMapping } = require("./lib/config-validation");

const PORT = Number(process.env.SURFACE_PLUS_PORT || 3120);
const HOST = process.env.SURFACE_PLUS_HOST || "127.0.0.1";
const CONFIG_PATH =
  process.env.SURFACE_PLUS_CONFIG ||
  path.join(__dirname, "surface-plus.config.json");
const LEGACY_CONFIG_PATH = path.join(os.homedir(), ".pico_companion_gui.json");
const SCRIPT_PATH =
  process.env.SURFACE_PLUS_SCRIPT ||
  path.join(
    __dirname,
    "..",
    "..",
    "surface_plus",
    "pico_companion_surface_bootfix_full.py"
  );
const PYTHON_CMD =
  process.env.SURFACE_PLUS_PYTHON ||
  (process.platform === "win32" ? "python" : "python3");
const AUTOSTART = process.env.SURFACE_PLUS_AUTOSTART !== "0";

const DEFAULT_CONFIG = {
  host: "127.0.0.1",
  sat_port: 16622,
  port: "AUTO",
  pico_port: "AUTO",
  device_id: "pico2",
  product_name: "PTZ_RGB",
  serial: "ptz_rgb",
  mapping: {},
};

const logs = [];
const picoConfig = {};

function pushLog(line) {
  const lines = String(line || "")
    .split(/\r?\n/)
    .map((item) => item.trimEnd())
    .filter(Boolean);

  for (const text of lines) {
    updatePicoConfigFromLog(text);
    const entry = `[${new Date().toISOString()}] ${text}`;
    logs.push(entry);
    while (logs.length > 200) logs.shift();
    console.log(`[surface-plus] ${text}`);
  }
}

function updatePicoConfigFromLog(text) {
  const cfgMatch = text.match(/(?:^|\s)PICO:\s+CFG:([^\s]+)=(.*)$/);
  if (cfgMatch) {
    picoConfig[cfgMatch[1]] = cfgMatch[2].trim();
    return;
  }

  const totalMatch = text.match(/Config Pico OK:\s+(\d+)\s+touches,\s+(\d+)\s+par ligne/);
  if (totalMatch) {
    picoConfig.KEYS_TOTAL = totalMatch[1];
    picoConfig.KEYS_PER_ROW = totalMatch[2];
  }
}

function readConfig() {
  if (!fs.existsSync(CONFIG_PATH) && fs.existsSync(LEGACY_CONFIG_PATH)) {
    try {
      fs.copyFileSync(LEGACY_CONFIG_PATH, CONFIG_PATH);
      pushLog(`profil migre depuis ${LEGACY_CONFIG_PATH}`);
    } catch (e) {
      pushLog(`migration profil impossible: ${e.message}`);
    }
  }

  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch (e) {
    return { ...DEFAULT_CONFIG };
  }
}

function sanitizeConfig(input) {
  const next = { ...readConfig() };
  const textFields = ["host", "port", "pico_port", "device_id", "product_name", "serial"];

  for (const field of textFields) {
    if (typeof input[field] === "string") next[field] = sanitizeProtocolText(field, input[field]);
  }

  if (input.sat_port !== undefined) {
    next.sat_port = sanitizeSatPort(input.sat_port);
  }

  if (input.mapping !== undefined) {
    next.mapping = sanitizeMapping(input.mapping);
  }

  if (!next.port) next.port = "AUTO";
  if (!next.pico_port) next.pico_port = next.port;
  return next;
}

function writeConfig(config) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  writeJsonAtomicSync(CONFIG_PATH, config);
}

const runtimeController = createRuntimeController({
  pythonCmd: PYTHON_CMD,
  scriptPath: SCRIPT_PATH,
  configPath: CONFIG_PATH,
  pushLog,
});

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(createSecurityAuthMiddleware());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/config", (req, res) => {
  res.json({ ok: true, config: readConfig(), configPath: CONFIG_PATH });
});

app.post("/api/config", (req, res) => {
  try {
    const config = sanitizeConfig(req.body || {});
    writeConfig(config);
    res.json({ ok: true, config, configPath: CONFIG_PATH });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    ...runtimeController.status(),
    configPath: CONFIG_PATH,
    scriptPath: SCRIPT_PATH,
    picoConfig,
    logs,
  });
});

app.post("/api/runtime/start", (req, res) => {
  const result = runtimeController.start();
  res.status(result.ok ? 200 : 500).json(result);
});

app.post("/api/runtime/stop", async (req, res) => {
  res.json(await runtimeController.stop());
});

app.post("/api/runtime/restart", async (req, res) => {
  const result = await runtimeController.restart();
  res.status(result.ok ? 200 : 500).json(result);
});

app.listen(PORT, HOST, () => {
  console.log(`[surface-plus] config UI on http://localhost:${PORT}`);
  console.log(`[surface-plus] profile ${CONFIG_PATH}`);
  if (AUTOSTART) runtimeController.start();
});