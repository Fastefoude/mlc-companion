"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseCpuSnapshot,
  calculateCpuUsage,
  parseMemInfo,
  parseTemperature,
  parseUptime,
  createMetricsCollector,
} = require("../lib/metrics-collector");

test("calculateCpuUsage retourne un pourcentage borné 0..100", () => {
  const prev = parseCpuSnapshot("cpu  100 0 100 700 0 0 0 0 0 0");
  const next = parseCpuSnapshot("cpu  180 0 120 760 0 0 0 0 0 0");
  const usage = calculateCpuUsage(prev, next);
  assert.equal(Math.round(usage), 63);
});

test("parseMemInfo calcule used/available en pourcentage", () => {
  const mem = parseMemInfo(["MemTotal:       1000000 kB", "MemAvailable:    250000 kB"].join("\n"));
  assert.equal(mem.totalKb, 1000000);
  assert.equal(mem.availableKb, 250000);
  assert.equal(mem.usedKb, 750000);
  assert.equal(mem.percentUsed, 75);
});

test("parseTemperature renvoie unavailable sur valeur absente", () => {
  const temp = parseTemperature("");
  assert.equal(temp.status, "unavailable");
});

test("parseUptime extrait les secondes depuis /proc/uptime", () => {
  assert.equal(parseUptime("12345.67 90.12\n"), 12346);
});

test("createMetricsCollector produit un snapshot cohérent malgré temperature indisponible", async () => {
  const readMap = new Map([
    ["/proc/stat", "cpu  100 0 100 700 0 0 0 0 0 0\n"],
    ["/proc/meminfo", "MemTotal:       1000000 kB\nMemAvailable:    300000 kB\n"],
    ["/proc/uptime", "500.0 10.0\n"],
    ["/sys/class/thermal/thermal_zone0/temp", ""],
  ]);

  const collector = createMetricsCollector({
    now: () => new Date("2026-07-14T12:00:00.000Z"),
    readFile: async (path) => {
      if (!readMap.has(path)) throw new Error(`missing ${path}`);
      return readMap.get(path);
    },
    execFile: async (cmd, args) => {
      if (cmd === "systemctl" && args[0] === "is-active") {
        return { stdout: "active\n" };
      }
      if (cmd === "df") {
        return { stdout: "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/root 1000000 700000 300000 70% /\n" };
      }
      if (cmd === "uptime") {
        return { stdout: " 12:00:00 up 10 min,  1 user,  load average: 0.25, 0.20, 0.10\n" };
      }
      throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
    },
  });

  const first = await collector.collect();
  assert.equal(first.ok, true);
  assert.equal(first.memory.percentUsed, 70);
  assert.equal(first.temperature.status, "unavailable");

  readMap.set("/proc/stat", "cpu  200 0 100 800 0 0 0 0 0 0\n");
  const second = await collector.collect();
  assert.equal(second.cpu.status, "ok");
  assert.equal(Math.round(second.cpu.percentUsed), 50);
  assert.equal(second.services.servercom.active, true);
  assert.equal(second.disk.percentUsed, 70);
});

test("createMetricsCollector inclut les métadonnées hôte typées dans le snapshot", async () => {
  const collector = createMetricsCollector({
    now: () => new Date("2026-11-30T20:00:00.000Z"),
    hostname: () => "mlc-beta",
    osType: () => "Linux",
    osRelease: () => "6.6.51-v8+",
    arch: () => "arm64",
    readFile: async (path) => {
      const values = {
        "/proc/stat": "cpu  100 0 100 700 0 0 0 0 0 0\n",
        "/proc/meminfo": "MemTotal:       1000000 kB\nMemAvailable:    300000 kB\n",
        "/proc/uptime": "500.0 10.0\n",
        "/sys/class/thermal/thermal_zone0/temp": "48000\n",
      };
      return values[path];
    },
    execFile: async (cmd, args) => {
      if (cmd === "systemctl") return { stdout: "active\n" };
      if (cmd === "df") return { stdout: "Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/root 1000000 700000 300000 70% /\n" };
      if (cmd === "uptime") return { stdout: " 12:00:00 up 10 min,  1 user,  load average: 0.25, 0.20, 0.10\n" };
      throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
    },
  });

  const snapshot = await collector.collect();

  assert.deepEqual(snapshot.host, {
    hostname: "mlc-beta",
    os: "Linux 6.6.51-v8+",
    arch: "arm64",
  });
});
