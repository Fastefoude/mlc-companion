"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const rootDir = path.resolve(__dirname, "..");
const canonicalInstaller = path.join(rootDir, "installateur", "install-servercom.sh");
const completeInstaller = path.join(rootDir, "installateur", "install-servercom-complete.sh");
const runtimePathsModule = path.join(rootDir, "src", "lib", "runtime-paths.js");
const displayManager = path.join(rootDir, "tools", "display-manager", "server.js");
const displayHelper = path.join(rootDir, "tools", "display-manager", "privileged", "mlc-displayctl.py");
const helperInstallers = [
  path.join(rootDir, "tools", "net-config-api", "privileged", "install-helper.sh"),
  path.join(rootDir, "tools", "companion-module-manager", "privileged", "install-helper.sh"),
  path.join(rootDir, "tools", "security", "privileged", "install-helper.sh"),
  path.join(rootDir, "tools", "manager", "privileged", "install-reboot-helper.sh"),
  path.join(rootDir, "tools", "display-manager", "privileged", "install-helper.sh"),
];

function read(file) {
  return fs.readFileSync(file, "utf8");
}

test("le contrat de chemins persistants sépare le code livré de l’état mutable", () => {
  assert.ok(
    fs.existsSync(runtimePathsModule),
    "src/lib/runtime-paths.js doit centraliser les chemins persistants"
  );

  if (!fs.existsSync(runtimePathsModule)) return;

  const { createRuntimePaths } = require(runtimePathsModule);
  const paths = createRuntimePaths({
    codeRoot: "/opt/ServerCOM",
    stateRoot: "/var/lib/servercom",
  });

  const expectedStateRoot = path.resolve("/var/lib/servercom");
  assert.deepEqual(paths, {
    stateRoot: expectedStateRoot,
    configPath: path.join(expectedStateRoot, "config.json"),
    projectPath: path.join(expectedStateRoot, "project.json"),
    assetsDir: path.join(expectedStateRoot, "assets"),
    surfacePlusConfigPath: path.join(expectedStateRoot, "surface-plus.config.json"),
  });
  assert.throws(
    () => createRuntimePaths({ codeRoot: "/opt/ServerCOM", stateRoot: "/opt/ServerCOM/state" }),
    /code livré|codeRoot|stateRoot/i
  );
});

test("l’installateur canonique crée servercom et exécute le service sous ce compte", () => {
  const source = read(canonicalInstaller);

  assert.match(source, /SERVICE_USER=servercom/);
  assert.match(source, /id "?\$SERVICE_USER"? >/);
  assert.match(source, /User=servercom/);
  assert.doesNotMatch(source, /\bid mlcomp\b/);
  assert.doesNotMatch(source, /User=mlcomp/);
  assert.doesNotMatch(source, /chown -R/);
  assert.match(source, /\/var\/lib\/servercom/);
});

test("le wrapper complet place les credentials Security sous le stockage servercom", () => {
  const source = read(completeInstaller);

  assert.match(source, /CREDENTIALS_DIR=\/var\/lib\/servercom\/security/);
  assert.match(source, /LEGACY_CREDENTIALS_FILE=\/home\/mlcomp\/\.security\/credentials\.json/);
  assert.match(source, /install -d -o servercom -g servercom -m 0700/);
  assert.match(source, /install -o servercom -g servercom -m 0600 "\$LEGACY_CREDENTIALS_FILE" "\$CREDENTIALS_FILE"/);
  assert.match(source, /runuser -u servercom/);
  assert.match(source, /servercom:servercom:700/);
  assert.match(source, /servercom:servercom:600/);
  assert.doesNotMatch(source, /CREDENTIALS_DIR=\/home\/mlcomp\/\.security/);
  assert.doesNotMatch(source, /runuser -u mlcomp/);
});

test("les cinq sudoers ne délèguent que les helpers bornés à servercom", () => {
  for (const helperInstaller of helperInstallers) {
    const source = read(helperInstaller);
    assert.match(source, /\bservercom ALL=\(root\) NOPASSWD:/, helperInstaller);
    assert.doesNotMatch(source, /\bmlcomp ALL=\(root\) NOPASSWD:/, helperInstaller);
    assert.doesNotMatch(source, /NOPASSWD:\s*ALL/, helperInstaller);
    assert.match(source, /visudo -cf/, helperInstaller);
  }
});

test("Display Manager cible explicitement le compte kiosk sans repli vers le home admin", () => {
  const source = read(displayManager);
  const helperSource = read(displayHelper);

  assert.match(source, /DISPLAY_MANAGER_KIOSK_HOME/);
  assert.doesNotMatch(source, /process\.env\.HOME\s*\|\|\s*["']\/home\/mlcomp["']/);
  assert.doesNotMatch(source, /["']\/home\/mlcomp["']/);
  assert.match(helperSource, /PRODUCTION_AUTOSTART = Path\("\/home\/kiosk\/\.config\/labwc\/autostart"\)/);
  assert.match(helperSource, /PRODUCTION_RC_XML = Path\("\/home\/kiosk\/\.config\/labwc\/rc\.xml"\)/);
  assert.doesNotMatch(helperSource, /\/home\/mlcomp/);
});
