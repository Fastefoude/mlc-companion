const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const test = require('node:test');

const rootDir = path.resolve(__dirname, '..');
const installer = path.join(rootDir, 'installateur', 'install-servercom.sh');

test('l’installateur expose une aide sans exiger root', () => {
  assert.ok(fs.existsSync(installer), 'installateur/install-servercom.sh doit exister');

  const output = execFileSync('sh', [installer, '--help'], {
    cwd: rootDir,
    encoding: 'utf8',
  });

  assert.match(output, /Usage:.*install-servercom\.sh/);
  assert.match(output, /--dry-run/);
});

test('le mode de harness refuse la racine et toute arborescence privilégiée de production', () => {
  const installerSource = fs.readFileSync(installer, 'utf8');
  assert.match(installerSource, /for protected_path in \/opt \/etc \/usr \/var \/home \/root/);
  assert.doesNotMatch(installerSource, /source doit être un dossier de transfert distinct/i);
  for (const installRoot of ['', '/', '/.', '/opt', '/opt/ServerCOM', '/opt/ServerCOM/test']) {
    const result = spawnSync('sh', [installer], {
      cwd: rootDir,
      encoding: 'utf8',
      env: { ...process.env, SERVERCOM_INSTALL_TEST_MODE: '1', SERVERCOM_INSTALL_ROOT: installRoot },
    });
    assert.notEqual(result.status, 0, `root interdit accepté: ${installRoot}`);
    assert.match(result.stderr, /mode de test (exige|refuse)/i);
  }
});

test('le mode de harness refuse tout composant lié hors du sandbox', () => {
  for (const linkedPath of ['opt', 'opt/ServerCOM', 'etc/systemd']) {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'servercom-symlink-'));
    const installRoot = path.join(sandbox, 'root');
    const outside = path.join(sandbox, 'outside');
    const link = path.join(installRoot, ...linkedPath.split('/'));
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(installRoot, '.servercom-install-harness'), 'test only\n');
    fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');

    const result = spawnSync('sh', [installer, '--help'], {
      cwd: rootDir,
      encoding: 'utf8',
      env: { ...process.env, SERVERCOM_INSTALL_TEST_MODE: '1', SERVERCOM_INSTALL_ROOT: installRoot },
    });

    assert.notEqual(result.status, 0, `le symlink ${linkedPath} hors sandbox a été accepté`);
    assert.match(result.stderr, /sort du root isolé/i);
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('l’installateur n’embarque aucune installation de package applicatif', () => {
  assert.ok(fs.existsSync(installer), 'installateur/install-servercom.sh doit exister');

  const source = fs.readFileSync(installer, 'utf8');
  assert.doesNotMatch(source, /\b(?:apt|npm|pip(?:3)?)\s+(?:install|ci)\b/i);
  assert.doesNotMatch(source, /\bufw\b/i);
});

test('le préflight exige Node 18+ et pyserial sans dépendre de npm', () => {
  const source = fs.readFileSync(installer, 'utf8');
  assert.doesNotMatch(source, /need_cmd npm/);
  assert.match(source, /NODE_MAJOR/);
  assert.match(source, /-ge 18/);
  assert.match(source, /import serial/);
  assert.match(source, /surface_plus\/pico_companion_surface_bootfix_full\.py/);
});

test('l’installateur accepte une exécution directe depuis /opt/ServerCOM sans redéployer le dossier', () => {
  const source = fs.readFileSync(installer, 'utf8');
  assert.match(source, /IN_PLACE_MODE=1/);
  assert.match(source, /Configuration directe du dossier déjà présent/);
  assert.doesNotMatch(source, /source doit être un dossier de transfert distinct/i);
});

test('le dossier transféré ne contient plus l’installateur historique à credentials usine', () => {
  assert.equal(fs.existsSync(path.join(rootDir, 'install-all.sh')), false);
});

test('le probe canonique utilise la readiness publique minimale', () => {
  const source = fs.readFileSync(installer, 'utf8');
  assert.match(source, /127\.0\.0\.1:3000\/api\/ready/);
  assert.doesNotMatch(source, /127\.0\.0\.1:3000\/status/);
});

test('le helper réseau valide un sudoers temporaire avant installation', () => {
  const helperInstaller = fs.readFileSync(
    path.join(rootDir, 'tools', 'net-config-api', 'privileged', 'install-helper.sh'),
    'utf8'
  );
  const validation = helperInstaller.indexOf('visudo -cf "$TEMP_SUDOERS"');
  const installation = helperInstaller.indexOf('install -o root -g root -m 0440 "$TEMP_SUDOERS" /etc/sudoers.d/mlc-networkctl');
  assert.ok(validation >= 0, 'validation du sudoers temporaire absente');
  assert.ok(installation > validation, 'sudoers installé avant validation');
});

test('l’installateur relève les sorties DSI via DRM sans dépendre de Wayland', () => {
  const source = fs.readFileSync(installer, 'utf8');
  const begin = source.indexOf('report_dsi_outputs() {');
  const end = source.indexOf('\n}\n', begin) + 3;
  assert.ok(begin >= 0 && end > begin, 'report_dsi_outputs doit exister');
  assert.doesNotMatch(source.slice(begin, end), /wlr-randr/);

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'servercom-drm-'));
  const drmDir = path.join(sandbox, 'drm');
  for (const [connector, status] of [['card1-DSI-1', 'connected\n'], ['card1-DSI-2', 'disconnected\n']]) {
    const connectorDir = path.join(drmDir, connector);
    fs.mkdirSync(connectorDir, { recursive: true });
    fs.writeFileSync(path.join(connectorDir, 'status'), status);
  }

  const harness = `
set -eu
DRM_CLASS_DIR='${drmDir.replaceAll('\\', '/')}'
log() { printf '%s\\n' "$*"; }
${source.slice(begin, end)}
report_dsi_outputs
`;
  const result = spawnSync('sh', ['-c', harness], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Sortie DSI détectée: DSI-1 \(connected\)/);
  assert.match(result.stdout, /Sortie DSI détectée: DSI-2 \(disconnected\)/);
  fs.rmSync(sandbox, { recursive: true, force: true });
});
