"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const { runFile } = require("../../net-config-api/lib/command");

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

function parseUptime(text = "") {
  const first = String(text).trim().split(/\s+/)[0];
  const seconds = Number(first);
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  return Math.round(seconds);
}

function parseLoadAverage(text = "") {
  const match = String(text).match(/load average:\s*([\d.]+)/i);
  return match ? Number(match[1]) : null;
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

async function defaultReadFile(path) {
  return fs.readFile(path, "utf8");
}

async function defaultExecFile(file, args) {
  try {
    return await runFile(file, args);
  } catch (error) {
    return {
      code: error.code || 1,
      stdout: String(error.stdout || ""),
      stderr: String(error.stderr || error.message || ""),
    };
  }
}

function createMetricsCollector(dependencies = {}) {
  const readFile = dependencies.readFile || defaultReadFile;
  const execFile = dependencies.execFile || defaultExecFile;
  const now = dependencies.now || (() => new Date());
  const cpus = dependencies.cpus || (() => os.cpus() || []);
  const hostname = dependencies.hostname || os.hostname;
  const osType = dependencies.osType || os.type;
  const osRelease = dependencies.osRelease || os.release;
  const arch = dependencies.arch || os.arch;

  let previousCpu = null;

  async function collect() {
    const [cpuRaw, memRaw, uptimeRaw, tempRaw] = await Promise.all([
      readFile("/proc/stat"),
      readFile("/proc/meminfo"),
      readFile("/proc/uptime"),
      readFile("/sys/class/thermal/thermal_zone0/temp").catch(() => ""),
    ]);

    const [servercomService, companionService, dfRoot, uptimeLoad] = await Promise.all([
      execFile("systemctl", ["is-active", "serverCOM.service"]),
      execFile("systemctl", ["is-active", "companion.service"]),
      execFile("df", ["-k", "/"]),
      execFile("uptime", []),
    ]);

    const currentCpu = parseCpuSnapshot(cpuRaw);
    const cpuPercent = calculateCpuUsage(previousCpu, currentCpu);
    previousCpu = currentCpu;

    const memory = parseMemInfo(memRaw);
    const temperature = parseTemperature(tempRaw);
    const disk = parseDfRoot(dfRoot.stdout || "");
    const loadAverage1m = parseLoadAverage(uptimeLoad.stdout || "");

    return {
      ok: true,
      collectedAt: now().toISOString(),
      host: {
        hostname: hostname(),
        os: `${osType()} ${osRelease()}`,
        arch: arch(),
      },
      cpu: {
        status: cpuPercent === null ? "warming" : "ok",
        percentUsed: cpuPercent,
        cores: cpus().length || null,
        loadAverage1m,
      },
      memory,
      temperature,
      disk,
      uptime: {
        seconds: parseUptime(uptimeRaw),
      },
      services: {
        servercom: {
          unit: "serverCOM.service",
          active: String(servercomService.stdout || "").trim() === "active",
        },
        companion: {
          unit: "companion.service",
          active: String(companionService.stdout || "").trim() === "active",
        },
      },
    };
  }

  return { collect };
}

function createCachedMetricsCollector({ collector, ttlMs = 2000, now = () => Date.now() } = {}) {
  if (!collector || typeof collector.collect !== "function") {
    throw new Error("collector.collect est requis");
  }
  if (!Number.isFinite(ttlMs) || ttlMs < 0) {
    throw new Error("ttlMs invalide");
  }

  let snapshot = null;
  let collectedAtMs = 0;
  let hasSnapshot = false;
  let pendingCollection = null;

  function collect() {
    const currentMs = now();
    if (hasSnapshot && currentMs - collectedAtMs < ttlMs) {
      return Promise.resolve(snapshot);
    }
    if (pendingCollection) return pendingCollection;

    try {
      pendingCollection = Promise.resolve(collector.collect()).then((nextSnapshot) => {
        snapshot = nextSnapshot;
        collectedAtMs = now();
        hasSnapshot = true;
        return snapshot;
      });
    } catch (error) {
      pendingCollection = Promise.reject(error);
    }

    return pendingCollection.finally(() => {
      pendingCollection = null;
    });
  }

  return { collect };
}

module.exports = {
  parseCpuSnapshot,
  calculateCpuUsage,
  parseMemInfo,
  parseTemperature,
  parseUptime,
  createMetricsCollector,
  createCachedMetricsCollector,
};
