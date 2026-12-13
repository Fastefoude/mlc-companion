'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { parseAutostart } = require('../tools/display-manager/lib/config-parser');
const { updateRcXmlContent } = require('../tools/display-manager/lib/touch-config');

const rootDir = path.resolve(__dirname, '..');
const installer = path.join(rootDir, 'installateur', 'install-pi5-lite.sh');

function readInstaller() {
  assert.ok(fs.existsSync(installer), 'installateur/install-pi5-lite.sh doit exister');
  return fs.readFileSync(installer, 'utf8');
}

function makeSandbox({ dsi = [{ connector: 'card0-DSI-0', status: 'connected' }] } = {}) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-pi5-sandbox-'));
  fs.writeFileSync(path.join(sandbox, '.pi5-install-harness'), '');
  const drmDir = path.join(sandbox, 'sys-class-drm');
  fs.mkdirSync(drmDir, { recursive: true });
  for (const entry of dsi) {
    const connectorDir = path.join(drmDir, entry.connector);
    fs.mkdirSync(connectorDir, { recursive: true });
    fs.writeFileSync(path.join(connectorDir, 'status'), `${entry.status}\n`);
  }
  return { sandbox, drmDir };
}

function runInstaller(sandbox, drmDir, extraArgs = []) {
  return spawnSync('sh', [installer, ...extraArgs], {
    cwd: rootDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      MLC_PI5_TEST_MODE: '1',
      MLC_PI5_ROOT: sandbox,
      MLC_DRM_CLASS_DIR: drmDir,
    },
  });
}

function posixMode(target) {
  const result = spawnSync('stat', ['-c', '%a', target], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return Number.parseInt(result.stdout.trim(), 8);
}

function readKioskFile(sandbox, name) {
  return fs.readFileSync(path.join(sandbox, 'home', 'kiosk', '.config', 'labwc', name), 'utf8');
}

test('l’orchestrateur expose une aide sans root', () => {
  const output = spawnSync('sh', [installer, '--help'], { cwd: rootDir, encoding: 'utf8' });
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /install-pi5-lite\.sh/);
  assert.match(output.stdout, /--kiosk-rotation/);
  assert.match(output.stdout, /--kiosk-output/);
  assert.match(output.stdout, /--skip-mlc-agent/);
});

test('l’orchestrateur ne touche pas au Wi-Fi et appelle les scripts existants', () => {
  const script = readInstaller();
  const codeLines = script
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'));

  assert.doesNotMatch(codeLines.join('\n'), /\/etc\/(?:hostapd|dnsmasq)/);
  // 2026-12-09 (décision admin) : l'unmask hostapd est AUTORISÉ — l'image Lite
  // neuve le livre masqué et c'est la condition première de l'activation UI.
  // Interdits inchangés : écrire la config Wi-Fi, DÉMARRER/ACTIVER hostapd.
  assert.doesNotMatch(script, /systemctl\s+(?:start|enable)\s+hostapd/);
  assert.doesNotMatch(script, /wpa_passphrase/);
  assert.match(script, /install-servercom-complete\.sh/);
  assert.match(script, /card\*-DSI-\*/);
});

test('Wi-Fi prêt en TEST_MODE : règle unmanaged et networkd en attente, sans activer d’AP', async (t) => {
  const { sandbox, drmDir } = makeSandbox();
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const unmanagedPath = path.join(sandbox, 'etc', 'NetworkManager', 'conf.d', '10-unmanaged-wlan0.conf');
  const disabledNetworkPath = path.join(sandbox, 'etc', 'systemd', 'network', '40-wifi.network.disabled');
  const first = runInstaller(sandbox, drmDir);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  assert.equal(fs.readFileSync(unmanagedPath, 'utf8'), '[keyfile]\nunmanaged-devices=interface-name:wlan0\n');
  assert.match(fs.readFileSync(disabledNetworkPath, 'utf8'), /Wi-Fi désactivé par défaut/);
  assert.equal(posixMode(unmanagedPath), 0o644);
  assert.equal(posixMode(disabledNetworkPath), 0o644);
  assert.equal(fs.existsSync(path.join(sandbox, 'etc', 'systemd', 'network', '40-wifi.network')), false);
  assert.doesNotMatch(first.stdout, /(?:start|enable) hostapd/);

  const second = runInstaller(sandbox, drmDir);
  assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
  assert.equal(fs.readFileSync(unmanagedPath, 'utf8'), '[keyfile]\nunmanaged-devices=interface-name:wlan0\n');
  const backupRoot = path.join(sandbox, 'var', 'backups', 'mlc-pi5-installer');
  const backupDirs = fs.readdirSync(backupRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(backupDirs.length >= 1);
  assert.equal(
    fs.readFileSync(path.join(backupRoot, backupDirs[0].name, '10-unmanaged-wlan0.conf'), 'utf8'),
    '[keyfile]\nunmanaged-devices=interface-name:wlan0\n',
  );
  assert.match(second.stdout, /Wi-Fi prêt/);
});

test('dry-run liste la préparation Wi-Fi sans écrire les artefacts', async (t) => {
  const { sandbox, drmDir } = makeSandbox();
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const result = runInstaller(sandbox, drmDir, ['--dry-run']);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /\[dry-run\] Wi-Fi prêt: création prévue.*10-unmanaged-wlan0\.conf.*40-wifi\.network\.disabled/);
  assert.equal(fs.existsSync(path.join(sandbox, 'etc', 'NetworkManager', 'conf.d', '10-unmanaged-wlan0.conf')), false);
  assert.equal(fs.existsSync(path.join(sandbox, 'etc', 'systemd', 'network', '40-wifi.network.disabled')), false);
});

test('bootstrap complet (0a/0b/0c) : pré-requis, Companion, réseau (décision admin 2026-12-09)', () => {
  const script = readInstaller();
  // 0a : pré-requis système installés si manquants (NodeSource 22, apt, raspi-config).
  assert.match(script, /deb\.nodesource\.com\/setup_22\.x/);
  assert.match(script, /raspi-config nonint do_spi 0/);
  assert.match(script, /raspi-config nonint do_i2c 0/);
  assert.match(script, /raspi-config nonint do_wifi_country FR/);
  // 0b : Companion installé si absent (plus de simple garde-fou d'échec).
  assert.match(script, /companion-pi\/main\/install\.sh/);
  assert.doesNotMatch(script, /companion\.service introuvable : installer Bitfocus Companion \(v4 §7\) avant de relancer/);
  // 0c : LAN fixe paramétrable, WAN jamais basculé en fixe automatiquement.
  assert.match(script, /--lan-address/);
  assert.match(script, /ipv4\.method manual ipv4\.addresses "\$LAN_ADDRESS"/);
  assert.doesNotMatch(script, /SSH_IFACE.*ipv4\.method manual/);
  // 0d : wait-online désactivés — le kiosk doit démarrer sans Internet (v4 §6.1).
  assert.match(script, /systemctl disable --now systemd-networkd-wait-online\.service/);
  assert.match(script, /systemctl disable --now NetworkManager-wait-online\.service/);
  // 6/6 est purement informatif pour le diagnostic d'accès extérieur : routes
  // et gestionnaires sont journalisés, sans changement automatique de WAN.
  assert.match(script, /ip route show default/);
  assert.match(script, /nmcli device status/);
  assert.match(script, /Recette routes par défaut/);
  assert.doesNotMatch(script, /WAN.*(?:connection|ipv4)\.(?:add|method manual)/i);
  // Fin d'installation : agent démarré, runtime redémarré, reboot automatique
  // (décision admin 2026-12-12 : « tout compris »), contournable par --skip-reboot.
  assert.match(script, /systemctl enable --now mlc-agent\.service/);
  assert.match(script, /systemctl restart serverCOM\.service/);
  assert.match(script, /systemctl reboot/);
  assert.match(script, /--skip-reboot/);
  // Idempotence : relancer ne doit rien casser.
  assert.match(script, /dpkg-query -W/);
  assert.match(script, /nmcli connection show "\$LAN_CONN"/);
});

test('kiosk adaptatif : connecteur DSI détecté, rotation par défaut 270, autostart et rc.xml conformes', async (t) => {
  const { sandbox, drmDir } = makeSandbox();
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const result = runInstaller(sandbox, drmDir);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /DSI-0/);

  const autostart = readKioskFile(sandbox, 'autostart');
  assert.match(autostart, /^wlr-randr --output DSI-0 --transform 270$/m);
  assert.match(autostart, /swayidle -w \\/);
  assert.match(autostart, /timeout 300 'wlr-randr --output DSI-0 --off'/);
  assert.match(autostart, /resume 'wlr-randr --output DSI-0 --on --transform 270'/);
  assert.match(autostart, /\/home\/kiosk\/kiosk\.sh &/);

  const rcXml = readKioskFile(sandbox, 'rc.xml');
  assert.equal((rcXml.match(/<device category="touch">/g) || []).length, 1);
  assert.match(rcXml, /<!-- display-manager-touch:start -->/);
  assert.match(rcXml, /<!-- display-manager-touch:end -->/);
  assert.match(rcXml, /<calibrationMatrix>0 1 0 -1 0 1<\/calibrationMatrix>/);
  assert.doesNotMatch(rcXml, /Goodix/);

  // Contrat réel Display Manager : l'autostart généré doit être parsable tel quel.
  const parsed = parseAutostart(autostart);
  assert.equal(parsed.outputName, 'DSI-0');
  assert.equal(parsed.rotation, 270);
  assert.equal(parsed.sleep.enabled, true);
  assert.equal(parsed.sleep.timeoutSeconds, 300);
  assert.equal(parsed.sleep.resumeRestoresTransform, true);

  // Mutation de rotation par l'UI : rc.xml doit rester à un unique bloc tactile.
  const rotated = updateRcXmlContent(rcXml, { rotation: 90 });
  assert.equal((rotated.match(/<device category="touch">/g) || []).length, 1);
  assert.match(rotated, /<calibrationMatrix>0 -1 1 1 0 0<\/calibrationMatrix>/);
});

test('kiosk adaptatif : rotation 90 en paramètre change autostart et matrice tactile', async (t) => {
  const { sandbox, drmDir } = makeSandbox();
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const result = runInstaller(sandbox, drmDir, ['--kiosk-rotation', '90']);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

  const autostart = readKioskFile(sandbox, 'autostart');
  assert.match(autostart, /--output DSI-0 --transform 90/);
  const rcXml = readKioskFile(sandbox, 'rc.xml');
  assert.match(rcXml, /<calibrationMatrix>0 -1 1 1 0 0<\/calibrationMatrix>/);
});

test('kiosk adaptatif : sans écran détecté, kiosk configuré et rotation/tactile « à valider »', async (t) => {
  const { sandbox, drmDir } = makeSandbox({ dsi: [] });
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const result = runInstaller(sandbox, drmDir);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /à valider/);
  assert.match(result.stdout, /DSI-1/);

  const autostart = readKioskFile(sandbox, 'autostart');
  const parsed = parseAutostart(autostart);
  assert.equal(parsed.outputName, 'DSI-1');
  assert.equal(parsed.rotation, 270);

  const rcXml = readKioskFile(sandbox, 'rc.xml');
  assert.equal((rcXml.match(/<device category="touch">/g) || []).length, 1);
});

test('kiosk : kiosk.sh, .profile et politique Chromium sont créés, aucun fichier Wi-Fi', async (t) => {
  const { sandbox, drmDir } = makeSandbox();
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const result = runInstaller(sandbox, drmDir);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

  const kioskScript = fs.readFileSync(path.join(sandbox, 'home', 'kiosk', 'kiosk.sh'), 'utf8');
  assert.match(kioskScript, /--kiosk/);
  assert.match(kioskScript, /127\.0\.0\.1:3000\/kiosk\.html/);

  const profile = fs.readFileSync(path.join(sandbox, 'home', 'kiosk', '.profile'), 'utf8');
  assert.match(profile, /exec dbus-run-session labwc/);

  const policyPath = path.join(sandbox, 'etc', 'chromium', 'policies', 'managed', 'kiosk.json');
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  assert.equal(policy.TranslateEnabled, false);

  const forbidden = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (/hostapd|dnsmasq/i.test(entry.name)) forbidden.push(target);
      if (entry.isDirectory()) walk(target);
    }
  };
  walk(sandbox);
  assert.deepEqual(forbidden, []);
});

test('l’orchestrateur transmet la sécurité et n’installe rien sur un hôte non Linux', async (t) => {
  const { sandbox, drmDir } = makeSandbox();
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const script = readInstaller();
  assert.match(script, /--security-password-stdin/);
  assert.match(script, /--security-login/);
  assert.doesNotMatch(script, /^\s*npm\s+(install|ci)\b/m);

  const result = runInstaller(sandbox, drmDir, ['--dry-run']);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /kiosk\.sh &/);
});
