const fs = require("fs");

function loadConfig(configPath = "./config.json") {
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const { httpPort, satelliteUrl, deviceId, debug } = config || {};

  if (!httpPort || !satelliteUrl || !deviceId) {
    throw new Error(
      "config.json invalide: httpPort/satelliteUrl/deviceId requis"
    );
  }

  return {
    httpPort,
    satelliteUrl,
    deviceId,
    debug: !!debug,
    surfacePlusAutostart: config.surfacePlusAutostart !== false,
  };
}

module.exports = { loadConfig };
