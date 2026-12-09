"use strict";

const fs = require("node:fs/promises");
const { execFile: execFileAsync } = require("node:child_process");
const os = require("node:os");

function parseCpuSnapshot(text = "") {
  const line = String(text)
    .split(/\r?\n/)
    .find((entry) => entry.trim().startsWith("cpu "));
  if (!line) return null;

  const values = line
    .trim()
    .split(/\s+/)
    .slice(1)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value));

  if (values.length < 4) return null;

  const idle = values[3] + (values[4] || 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  return { idle, total };
}

function calculateCpuUsage(previous, current) {
  if (!previous || !current) return null;
  const totalDelta = current.total - previous.total;
  const idleDelta = current.idle - previous.idle;
  if (!Number.isFinite(totalDelta) || totalDelta <= 0) return null;
  const used = ((totalDelta - idleDelta) / totalDelta) * 100;
  return Math.max(0, Math.min(100, used));
}

function parseMemInfo(text = "") {
  const lines = String(text).split(/\r?\n/);
  const values = new Map();
  for (const line of lines) {
    const match = line.match(/^([A-Za-z_]+):\s+(\d+)\s+kB$/);
    if (match) values.set(match[1], Number(match[2]));
  }

  const totalKb = values.get("MemTotal");
  if (!Number.isFinite(totalKb) || totalKb <= 0) {
    return { status: "unavailable" };
  }

  const availableKb = Number.isFinite(values.get("MemAvailable"))
    ? values.get("MemAvailable")
    : values.get("MemFree") || 0;
  const usedKb = Math.max(0, totalKb - availableKb);
  const percentUsed = Number(((usedKb / totalKb) * 100).toFixed(2));

  return { status: "ok", totalKb, availableKb, usedKb, percentUsed };
}

function parseTemperature(text = "") {
  const value = Number(String(text).trim());
  if (!Number.isFinite(value) || value <= 0) {
    return { status: "unavailable", celsius: null };
  }
  const celsius = Number((value / 1000).toFixed(1));
  const status = celsius >= 80 ? "critical" : celsius >= 70 ? "warning" : "ok";
  return { status, celsius };
}

function parseDfRoot(text = "") {
  const lines = String(text).trim().split(/\r?\n/).filter(Boolean);
  const rootLine = lines.find((line) => /\s\/\s*$/.test(line));
  if (!rootLine) return { status: "unavailable" };
  const cols = rootLine.trim().split(/\s+/);
  const availableKb = Number(cols[3]);
  const percentRaw = cols[4] || "";
  const percentUsed = Number(String(percentRaw).replace("%", ""));
  if (!Number.isFinite(availableKb) || !Number.isFinite(percentUsed)) {
    return { status: "unavailable" };
  }
  return { status: "ok", availableKb, percentUsed };
}

async function runCommand(file, args) {
  try {
    const result = await new Promise((resolve, reject) => {
      execFileAsync(file, args, { windowsHide: true }, (error, stdout, stderr) => {
        if (error) {
          error.stdout = String(stdout || "");
          error.stderr = String(stderr || "");
          reject(error);
          return;
        }
        resolve({ code: 0, stdout: String(stdout || "") });
      });
    });
    return result.stdout;
  } catch (_error) {
    return "";
  }
}

function createSystemMetricsCollector(dependencies = {}) {
  const readFile = dependencies.readFile || fs.readFile;
  const runFile = dependencies.runFile || runCommand;
  const cpus = dependencies.cpus || (() => os.cpus() || []);

  let previousCpu = null;

  async function collect() {
    // Sur Windows, les chemins /proc et /sys n'existent pas - on retourne un fallback
    let cpuRaw, memRaw, tempRaw, dfRoot;

    try {
      cpuRaw = await readFile("/proc/stat", "utf8").catch(() => "");
    } catch {
      cpuRaw = "";
    }

    try {
      memRaw = await readFile("/proc/meminfo", "utf8").catch(() => "");
    } catch {
      memRaw = "";
    }

    try {
      tempRaw = await readFile("/sys/class/thermal/thermal_zone0/temp", "utf8").catch(() => "");
    } catch {
      tempRaw = "";
    }

    try {
      dfRoot = await runFile("df", ["-k", "/"]);
    } catch {
      dfRoot = "";
    }

    const currentCpu = parseCpuSnapshot(cpuRaw);
    const cpuPercent = calculateCpuUsage(previousCpu, currentCpu);
    previousCpu = currentCpu;

    const memory = parseMemInfo(memRaw);
    const temperature = parseTemperature(tempRaw);
    const disk = parseDfRoot(dfRoot);

    return {
      ok: true,
      cpu: {
        status: cpuPercent === null ? "warming" : "ok",
        percentUsed: cpuPercent,
        cores: cpus().length || null,
      },
      memory,
      temperature,
      disk,
    };
  }

  return { collect };
}

module.exports = {
  createSystemMetricsCollector,
  parseCpuSnapshot,
  calculateCpuUsage,
  parseMemInfo,
  parseTemperature,
  parseDfRoot,
};