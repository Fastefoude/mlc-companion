"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const rootDir = path.resolve(__dirname, "..");
const installerSource = fs.readFileSync(path.join(rootDir, "installateur", "install-servercom.sh"), "utf8");

function writeExecutable(file, content) {
  fs.writeFileSync(file, content, { mode: 0o755 });
}

test("l’installateur restaure automatiquement l’ancienne version après un échec de helper", () => {
  assert.match(installerSource, /SERVERCOM_INSTALL_ROOT/,
    "un root de test explicite est requis avant d’exécuter le harness");
  assert.match(installerSource, /rollback_install/);
  assert.match(installerSource, /INSTALL_COMMITTED/);
  assert.match(installerSource, /backup_helper_artifacts/);

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-installer-"));
  const source = path.join(sandbox, "source");
  const fakeBin = path.join(sandbox, "bin");
  const target = path.join(sandbox, "root", "opt", "ServerCOM");
  fs.mkdirSync(path.join(source, "installateur"), { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(path.join(source, "src"), { recursive: true });
  fs.mkdirSync(path.join(source, "tools"), { recursive: true });
  fs.mkdirSync(path.join(source, "node_modules"), { recursive: true });
  for (const rel of [
    "surface_plus/pico_companion_surface_bootfix_full.py",
    "tools/net-config-api/privileged/install-helper.sh",
    "tools/companion-module-manager/privileged/install-helper.sh",
    "tools/security/privileged/install-helper.sh",
    "tools/manager/privileged/install-reboot-helper.sh",
    "tools/display-manager/privileged/install-helper.sh",
  ]) {
    const file = path.join(source, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "#!/bin/sh\nexit 0\n");
  }
  fs.copyFileSync(path.join(rootDir, "installateur", "install-servercom.sh"), path.join(source, "installateur", "install-servercom.sh"));
  for (const file of ["index.js", "package.json", "config.json", "project.json"]) {
    fs.writeFileSync(path.join(source, file), file.endsWith(".json") ? "{}\n" : "// fixture\n");
  }
  fs.writeFileSync(path.join(source, "new-only.txt"), "new\n");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(sandbox, "root", ".servercom-install-harness"), "test only\n");
  fs.writeFileSync(path.join(target, "old-marker.txt"), "old\n");
  fs.writeFileSync(path.join(target, "config.json"), "{\"old\":true}\n");
  fs.writeFileSync(path.join(target, "project.json"), "{\"old\":true}\n");
  const helperDir = path.join(sandbox, "root", "usr", "local", "sbin");
  const sudoersDir = path.join(sandbox, "root", "etc", "sudoers.d");
  fs.mkdirSync(helperDir, { recursive: true });
  fs.mkdirSync(sudoersDir, { recursive: true });
  fs.writeFileSync(path.join(helperDir, "mlc-networkctl"), "old-network-helper\n");
  fs.writeFileSync(path.join(sudoersDir, "mlc-networkctl"), "old-network-sudoers\n");
  const unitPath = path.join(sandbox, "root", "etc", "systemd", "system", "serverCOM.service");
  fs.mkdirSync(path.dirname(unitPath), { recursive: true });
  fs.writeFileSync(unitPath, "old-unit\n");
  const moduleStateRoot = path.join(sandbox, "root", "var", "lib", "servercom", "companion-module-manager");
  const uploadsDir = path.join(moduleStateRoot, "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.chmodSync(moduleStateRoot, 0o755);
  fs.chmodSync(uploadsDir, 0o711);
  const systemctlLog = path.join(sandbox, "systemctl.log");
  const chmodLog = path.join(sandbox, "chmod.log");
  const chownLog = path.join(sandbox, "chown.log");

  writeExecutable(path.join(fakeBin, "id"), "#!/bin/sh\n[ \"${1:-}\" = -u ] && printf '0\\n'\nexit 0\n");
  writeExecutable(path.join(fakeBin, "node"), "#!/bin/sh\n[ \"${1:-}\" = -p ] && printf '22\\n'\nexit 0\n");
  for (const command of ["python3", "visudo", "curl", "ss", "journalctl", "useradd"]) {
    writeExecutable(path.join(fakeBin, command), "#!/bin/sh\nexit 0\n");
  }
  writeExecutable(path.join(fakeBin, "chmod"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CHMOD_LOG\"\nexit 0\n");
  writeExecutable(path.join(fakeBin, "chown"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$CHOWN_LOG\"\nexit 0\n");
  writeExecutable(path.join(fakeBin, "stat"), `#!/bin/sh
case "$3" in
  */uploads) printf '711 13 14\\n' ;;
  */companion-module-manager) printf '755 11 12\\n' ;;
  *) exit 1 ;;
esac
`);
  writeExecutable(path.join(fakeBin, "systemctl"), `#!/bin/sh
printf '%s\n' "$*" >> "$SYSTEMCTL_LOG"
if [ "$1" = "is-active" ] && [ "$3" = "serverCOM.service" ]; then exit 0; fi
if [ "$1" = "is-enabled" ] && [ "$3" = "serverCOM.service" ]; then exit 1; fi
if [ "$1" = "daemon-reload" ]; then exit 1; fi
exit 0
`);
  writeExecutable(path.join(fakeBin, "install"), `#!/bin/sh
last=""
mode_dir=0
for arg in "$@"; do
  [ "$arg" = "-d" ] && mode_dir=1
  last="$arg"
done
if [ "$mode_dir" -eq 1 ]; then mkdir -p "$last"; exit 0; fi
prev=""
for arg in "$@"; do
  case "$arg" in -*) ;; *) prev="$last_nonopt"; last_nonopt="$arg" ;; esac
done
mkdir -p "$(dirname "$last_nonopt")"
cp "$prev" "$last_nonopt"
`);

  const result = spawnSync("sh", [path.join(source, "installateur", "install-servercom.sh")], {
    cwd: source,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
      SERVERCOM_INSTALL_TEST_MODE: "1",
      SERVERCOM_INSTALL_ROOT: path.join(sandbox, "root"),
      SERVERCOM_INSTALL_TEST_FAIL_HELPER: "security",
      SYSTEMCTL_LOG: systemctlLog,
      CHMOD_LOG: chmodLog,
      CHOWN_LOG: chownLog,
    },
  });

  assert.equal(result.status, 70, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.existsSync(path.join(target, "old-marker.txt")), true, result.stderr);
  assert.equal(fs.existsSync(path.join(target, "new-only.txt")), false, result.stderr);
  assert.equal(fs.readFileSync(path.join(helperDir, "mlc-networkctl"), "utf8"), "old-network-helper\n");
  assert.equal(fs.readFileSync(path.join(sudoersDir, "mlc-networkctl"), "utf8"), "old-network-sudoers\n");
  assert.equal(fs.existsSync(path.join(helperDir, "mlc-modulectl")), false);
  assert.equal(fs.existsSync(path.join(sudoersDir, "mlc-modulectl")), false);
  assert.equal(fs.existsSync(path.join(helperDir, "mlc-displayctl")), false);
  assert.equal(fs.existsSync(path.join(sudoersDir, "mlc-displayctl")), false);
  assert.equal(fs.readFileSync(unitPath, "utf8"), "old-unit\n");
  const chmodCalls = fs.readFileSync(chmodLog, "utf8");
  assert.match(chmodCalls, /^755 .*companion-module-manager$/m);
  assert.match(chmodCalls, /^711 .*companion-module-manager\/uploads$/m);
  const chownCalls = fs.readFileSync(chownLog, "utf8");
  assert.match(chownCalls, /^root:servercom .*companion-module-manager .*companion-module-manager\/exports$/m);
  assert.match(chownCalls, /^servercom:servercom .*companion-module-manager\/uploads$/m);
  assert.match(chownCalls, /^11:12 .*companion-module-manager$/m);
  assert.match(chownCalls, /^13:14 .*companion-module-manager\/uploads$/m);
  for (const name of ["work", "quarantine", "exports"]) {
    assert.equal(fs.existsSync(path.join(moduleStateRoot, name)), false, `${name} devait être retiré par rollback`);
  }
  assert.equal(fs.existsSync(path.join(sandbox, "root", "var", "lib", "servercom", "config.json")), false);
  assert.equal(fs.existsSync(path.join(sandbox, "root", "var", "lib", "servercom", "project.json")), false);
  assert.equal(fs.existsSync(path.join(sandbox, "root", "var", "lib", "servercom", "assets")), false);
  assert.match(fs.readFileSync(systemctlLog, "utf8"), /^disable serverCOM\.service$/m);
  assert.match(result.stderr, /Retour arrière automatique/);
  assert.match(result.stderr, /ÉCHEC CRITIQUE DU ROLLBACK: daemon-reload/);
  assert.match(result.stderr, /rollback est incomplet; intervention manuelle requise/);
});

test("un échec du premier stop conserve l’unité systemd préexistante", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-stop-"));
  const installRoot = path.join(sandbox, "root");
  const fakeBin = path.join(sandbox, "bin");
  const unitPath = path.join(installRoot, "etc", "systemd", "system", "serverCOM.service");
  fs.mkdirSync(path.dirname(unitPath), { recursive: true });
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(path.join(installRoot, ".servercom-install-harness"), "test only\n");
  fs.writeFileSync(unitPath, "ancienne-unité\n");

  writeExecutable(path.join(fakeBin, "id"), "#!/bin/sh\n[ \"${1:-}\" = -u ] && printf '0\\n'\nexit 0\n");
  writeExecutable(path.join(fakeBin, "node"), "#!/bin/sh\n[ \"${1:-}\" = -p ] && printf '22\\n'\nexit 0\n");
  for (const command of ["python3", "visudo", "curl", "ss", "journalctl", "chown", "chmod", "install", "useradd"]) {
    writeExecutable(path.join(fakeBin, command), "#!/bin/sh\nexit 0\n");
  }
  writeExecutable(path.join(fakeBin, "systemctl"), `#!/bin/sh
case "$1" in
  is-active) exit 0 ;;
  is-enabled) exit 1 ;;
  stop) exit 1 ;;
  *) exit 0 ;;
esac
`);

  const result = spawnSync("sh", [path.join(rootDir, "installateur", "install-servercom.sh")], {
    cwd: rootDir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
      SERVERCOM_INSTALL_TEST_MODE: "1",
      SERVERCOM_INSTALL_ROOT: installRoot,
    },
  });

  assert.equal(result.status, 70, `${result.stdout}\n${result.stderr}`);
  assert.equal(fs.readFileSync(unitPath, "utf8"), "ancienne-unité\n");
  assert.match(result.stderr, /ÉCHEC CRITIQUE DU ROLLBACK: arrêt du service/);
  fs.rmSync(sandbox, { recursive: true, force: true });
});
