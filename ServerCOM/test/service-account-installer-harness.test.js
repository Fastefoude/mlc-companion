"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const rootDir = path.resolve(__dirname, "..");
const installer = path.join(rootDir, "installateur", "install-servercom.sh");

function writeExecutable(file, content) {
  fs.writeFileSync(file, content, { mode: 0o755 });
}

function shellPath(file) {
  return file.replaceAll("\\", "/");
}

test("l’installateur prépare servercom, l’état persistant et une unité non-root dans le harness", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-service-account-"));
  const source = path.join(sandbox, "source");
  const installRoot = path.join(sandbox, "root");
  const fakeBin = path.join(sandbox, "bin");
  const useraddLog = path.join(sandbox, "useradd.log");
  const chmodLog = path.join(sandbox, "chmod.log");
  fs.mkdirSync(path.join(source, "installateur"), { recursive: true });
  fs.mkdirSync(path.join(source, "src"), { recursive: true });
  fs.mkdirSync(path.join(source, "tools"), { recursive: true });
  fs.mkdirSync(path.join(source, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(source, "surface_plus"), { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(path.join(installRoot, ".servercom-install-harness"), "test only\n");

  fs.copyFileSync(installer, path.join(source, "installateur", "install-servercom.sh"));
  for (const file of ["index.js", "package.json", "config.json", "project.json"]) {
    fs.writeFileSync(path.join(source, file), file.endsWith(".json") ? '{"from":"transfer"}\n' : "// fixture\n");
  }
  fs.writeFileSync(path.join(source, "surface_plus", "pico_companion_surface_bootfix_full.py"), "# fixture\n");
  for (const relativePath of [
    "tools/net-config-api/privileged/install-helper.sh",
    "tools/companion-module-manager/privileged/install-helper.sh",
    "tools/security/privileged/install-helper.sh",
    "tools/manager/privileged/install-reboot-helper.sh",
    "tools/display-manager/privileged/install-helper.sh",
  ]) {
    const file = path.join(source, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "#!/bin/sh\nexit 0\n");
  }
  fs.mkdirSync(path.join(source, "public", "img"), { recursive: true });
  fs.writeFileSync(path.join(source, "public", "img", "from-transfer.png"), "image\n");

  // Reproduit un artefact extrait avec umask 077 : le service doit tout de même lire le code livré.
  fs.chmodSync(source, 0o700);
  fs.chmodSync(path.join(source, "index.js"), 0o600);
  fs.chmodSync(path.join(source, "node_modules"), 0o700);
  fs.chmodSync(path.join(source, "src"), 0o700);

  writeExecutable(path.join(fakeBin, "id"), `#!/bin/sh
if [ "\${1:-}" = "-u" ]; then printf '0\\n'; exit 0; fi
[ "\${1:-}" = "servercom" ] && exit 1
exit 0
`);
  writeExecutable(path.join(fakeBin, "useradd"), `#!/bin/sh
printf '%s\\n' "$*" >> "${shellPath(useraddLog)}"
exit 0
`);
  writeExecutable(path.join(fakeBin, "node"), "#!/bin/sh\n[ \"${1:-}\" = -p ] && printf '22\\n'\nexit 0\n");
  for (const command of ["python3", "visudo", "curl", "ss", "journalctl", "chown"]) {
    writeExecutable(path.join(fakeBin, command), "#!/bin/sh\nexit 0\n");
  }
  writeExecutable(path.join(fakeBin, "chmod"), `#!/bin/sh
printf '%s\\n' "$*" >> "${shellPath(chmodLog)}"
exit 0
`);
  writeExecutable(path.join(fakeBin, "systemctl"), "#!/bin/sh\n[ \"$1\" = is-active ] && exit 0\n[ \"$1\" = is-enabled ] && exit 0\nexit 0\n");
  writeExecutable(path.join(fakeBin, "install"), `#!/bin/sh
is_dir=0
last=""
for arg in "$@"; do
  [ "$arg" = "-d" ] && is_dir=1
  last="$arg"
done
if [ "$is_dir" -eq 1 ]; then mkdir -p "$last"; exit 0; fi
for arg in "$@"; do
  case "$arg" in -*) ;; *) source="$destination"; destination="$arg" ;; esac
done
mkdir -p "$(dirname "$destination")"
cp "$source" "$destination"
`);

  const result = spawnSync("sh", [path.join(source, "installateur", "install-servercom.sh")], {
    cwd: source,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
      SERVERCOM_INSTALL_TEST_MODE: "1",
      SERVERCOM_INSTALL_ROOT: installRoot,
    },
  });

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const chmodCalls = fs.readFileSync(chmodLog, "utf8");
  assert.match(chmodCalls, /0750/);
  assert.match(chmodCalls, /g\+r/);
  assert.match(chmodCalls, /g\+rx/);
  assert.match(fs.readFileSync(useraddLog, "utf8"), /--system/);
  assert.match(fs.readFileSync(useraddLog, "utf8"), /servercom/);
  const unit = fs.readFileSync(path.join(installRoot, "etc", "systemd", "system", "serverCOM.service"), "utf8");
  assert.match(unit, /User=servercom/);
  assert.match(unit, /Environment=SERVERCOM_STATE_DIR=\/var\/lib\/servercom/);
  assert.match(unit, /Environment=DISPLAY_MANAGER_KIOSK_HOME=\/home\/kiosk/);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(installRoot, "var", "lib", "servercom", "config.json"), "utf8")),
    { from: "transfer" }
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(installRoot, "var", "lib", "servercom", "project.json"), "utf8")),
    { from: "transfer" }
  );
  assert.equal(fs.existsSync(path.join(installRoot, "var", "lib", "servercom", "assets", "from-transfer.png")), true);
  fs.rmSync(sandbox, { recursive: true, force: true });
});
