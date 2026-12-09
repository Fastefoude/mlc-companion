const path = require("path");
const { fork } = require("child_process");

function safeFork(label, scriptPath, env = {}, options = {}) {
  const forkImpl = options.forkImpl || fork;
  try {
    const child = forkImpl(scriptPath, [], {
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      console.log(`[${label}] exited`, code);
      if (!options.isStopping() && options.onUnexpectedExit) {
        options.onUnexpectedExit(label, code);
      }
    });
    child.on("error", (error) => {
      child.servercomSpawnError = error;
      console.error(`[${label}] child process error:`, error);
      if (!options.isStopping() && options.onUnexpectedExit) {
        options.onUnexpectedExit(label, null, error);
      }
    });
    return child;
  } catch (error) {
    console.error(`Failed to start ${label}:`, error);
    options.onUnexpectedExit?.(label, null);
    return null;
  }
}

function startTools(baseDir, config = {}, dependencies = {}) {
  const children = [];
  let stopping = false;
  let stopPromise = null;
  const shutdownGraceMs = dependencies.shutdownGraceMs ?? 2000;
  const options = {
    forkImpl: dependencies.forkImpl || fork,
    onUnexpectedExit: dependencies.onUnexpectedExit,
    isStopping: () => stopping,
  };
  const launch = (label, relativePath, env = {}) => {
    const child = safeFork(label, path.join(baseDir, relativePath), env, options);
    if (child) children.push(child);
  };

  launch("net-config-api", "tools/net-config-api/server.js", {
    NETCFG_PORT: process.env.NETCFG_PORT || "3101",
  });
  launch("server-log", "tools/server-log/server.js", {
    LOG_PORT: process.env.LOG_PORT || "3110",
    LOG_HOST: "127.0.0.1",
    LOG_UNIT: "serverCOM.service",
  });
  launch("surface-plus", "tools/surface-plus/server.js", {
    SURFACE_PLUS_PORT: process.env.SURFACE_PLUS_PORT || "3120",
    SURFACE_PLUS_HOST: "127.0.0.1",
    SURFACE_PLUS_AUTOSTART: config.surfacePlusAutostart ? "1" : "0",
    SURFACE_PLUS_SCRIPT:
      process.env.SURFACE_PLUS_SCRIPT ||
      path.join(baseDir, "surface_plus", "pico_companion_surface_bootfix_full.py"),
    SURFACE_PLUS_CONFIG:
      dependencies.surfacePlusConfigPath ||
      process.env.SURFACE_PLUS_CONFIG ||
      path.join(baseDir, "tools", "surface-plus", "surface-plus.config.json"),
  });
  launch("companion-module-manager", "tools/companion-module-manager/server.js", {
    MODULE_MANAGER_PORT: process.env.MODULE_MANAGER_PORT || "3130",
    MODULE_MANAGER_HOST: "127.0.0.1",
  });
  launch("display-manager", "tools/display-manager/server.js", {
    DISPLAY_MANAGER_PORT: process.env.DISPLAY_MANAGER_PORT || "3140",
    DISPLAY_MANAGER_HOST: "127.0.0.1",
  });
  launch("security-tool", "tools/security/server.js", {
    SECURITY_PORT: process.env.SECURITY_PORT || "3150",
    SECURITY_HOST: "127.0.0.1",
  });
  launch("mlc-agent-manager", "tools/mlc-agent-manager/server.js", {
    MLC_AGENT_MANAGER_PORT: process.env.MLC_AGENT_MANAGER_PORT || "3160",
    MLC_AGENT_MANAGER_HOST: "127.0.0.1",
    // Port HTTP ServerCOM que Centrale joindra pour le reboot push (IP LAN).
    SERVERCOM_REBOOT_PORT: String(Number(config.httpPort) || 3000),
  });

  return {
    children,
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      stopPromise = Promise.all(children.map((child) => new Promise((resolve, reject) => {
        if (child.servercomSpawnError) return reject(child.servercomSpawnError);
        if (child.exitCode !== undefined && child.exitCode !== null) return resolve();
        let settled = false;
        let termTimer = null;
        let killTimer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(termTimer);
          clearTimeout(killTimer);
          child.removeListener("error", failOnError);
          resolve();
        };
        const failOnError = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(termTimer);
          clearTimeout(killTimer);
          child.removeListener("exit", finish);
          reject(error);
        };
        const failBounded = () => {
          if (settled) return;
          settled = true;
          child.removeListener("exit", finish);
          child.removeListener("error", failOnError);
          reject(new Error(`Processus enfant pid=${child.pid ?? "inconnu"} sans événement exit après SIGKILL`));
        };
        child.once("exit", finish);
        child.once("error", failOnError);
        if (!child.killed) child.kill("SIGTERM");
        termTimer = setTimeout(() => {
          if (settled) return;
          child.kill("SIGKILL");
          if (!settled) killTimer = setTimeout(failBounded, shutdownGraceMs);
        }, shutdownGraceMs);
      })));
      return stopPromise;
    },
  };
}

module.exports = { safeFork, startTools };
