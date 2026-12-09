const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const test = require('node:test');

const rootDir = path.resolve(__dirname, '..');
const installer = path.join(rootDir, 'installateur', 'install-servercom-complete.sh');

function source() {
  assert.ok(fs.existsSync(installer), 'installateur/install-servercom-complete.sh doit exister');
  return fs.readFileSync(installer, 'utf8');
}

function shellPath(file) {
  return file.replaceAll('\\', '/');
}

test('l’installateur complet expose une aide sans exiger root', () => {
  const output = execFileSync('sh', [installer, '--help'], {
    cwd: rootDir,
    encoding: 'utf8',
  });

  assert.match(output, /Usage:.*install-servercom-complete\.sh/);
  assert.match(output, /--security-login/);
  assert.match(output, /--security-password-stdin/);
  assert.match(output, /--reset-security-credentials/);
  assert.match(output, /--netcfg-host/);
  assert.match(output, /--dry-run/);
  assert.match(output, /directement depuis \/opt\/ServerCOM/i);
});

test('l’installateur complet délègue le déploiement au script canonique', () => {
  const script = source();

  assert.match(script, /install-servercom\.sh/);
  assert.match(script, /--dry-run/);
  assert.match(script, /TARGET_DIR=\/opt\/ServerCOM/);
  assert.doesNotMatch(script, /\b(?:apt|npm|pip(?:3)?)\s+(?:install|ci)\b/i);
});

test('l’installateur complet collecte le mot de passe avant toute mutation canonique', () => {
  const script = source();
  assert.ok(script.lastIndexOf('read_security_password') < script.lastIndexOf('sh "$CANONICAL_INSTALLER"'));
});

test('l’installateur complet ne contient aucun secret usine et préserve les credentials par défaut', () => {
  const script = source();

  assert.doesNotMatch(script, /password1234|MotDePasseFort/i);
  assert.match(script, /--reset-security-credentials/);
  assert.match(script, /credentials[^\n]*déjà|déjà[^\n]*credentials/i);
  assert.match(script, /--password-stdin/);
});

test('l’installateur complet configure Security et Network Manager sans modifier UFW', () => {
  const script = source();

  assert.match(script, /NETCFG_HOST=127\.0\.0\.1/);
  assert.match(script, /127\.0\.0\.1 ou 0\.0\.0\.0 \(défaut: 127\.0\.0\.1\)/);
  assert.match(script, /MLC_SECURITY_CREDENTIALS_FILE/);
  assert.match(script, /security-credentials\.conf/);
  assert.match(script, /NETCFG_HOST/);
  assert.match(script, /netconf-host\.conf/);
  assert.doesNotMatch(script, /\bufw\s+(?:enable|disable|default|allow|deny|reset|delete|insert)/i);
});

test('l’installateur complet termine après signal et restaure ses mutations après échec', () => {
  const script = source();

  assert.match(script, /trap 'on_exit \$\?' EXIT/);
  assert.match(script, /trap 'exit 1' HUP INT TERM/);
  assert.match(script, /snapshot_wrapper_state/);
  assert.match(script, /credentials-dir\.meta/);
  assert.match(script, /stat -c ['"]%a %u %g['"] "\$CREDENTIALS_DIR"/);
  assert.match(script, /rollback_wrapper_state/);
  assert.match(script, /wrapper_rollback_error/);
  assert.match(script, /status=70/);
  assert.match(script, /restore_snapshot_file "\$CREDENTIALS_FILE" credentials\.json/);
  assert.match(script, /restore_snapshot_file "\$LEGACY_CREDENTIALS_FILE" legacy-credentials\.json/);
  assert.match(script, /rm -f "\$LEGACY_CREDENTIALS_FILE"/);
  assert.match(script, /WRAPPER_MUTATED=1[\s\S]*initialize_credentials_if_needed/);
  assert.match(script, /validate_runtime[\s\S]*WRAPPER_COMMITTED=1/);
});

test('l’installateur complet contrôle service, helpers, HTTP, ports et authentification', () => {
  const script = source();

  assert.match(script, /systemctl is-active/);
  assert.match(script, /systemctl is-enabled/);
  assert.match(script, /visudo -cf/);
  assert.match(script, /\/api\/health/);
  assert.match(script, /\/api\/auth\/login/);
  assert.match(script, /:3000\|:3101\|:3110\|:3120\|:3130\|:3140\|:3150/);
});

test('l’installateur complet valide les binds loopback et les API proxyfiées authentifiées', () => {
  const script = source();

  assert.match(script, /validate_loopback_listener\(\)/);
  assert.match(script, /for port in 3101 3110 3120 3130 3140 3150; do\s+validate_loopback_listener \$port/s);
  for (const route of [
    '/network/api/network/status',
    '/server-log/api/health',
    '/surface-plus/api/config',
    '/modules/api/modules',
    '/security/api/health',
  ]) {
    assert.match(script, new RegExp(`validate_proxy_json '${route.replaceAll('/', '\\/')}'`));
  }
  assert.match(script, /validate_display_proxy\(\)/);
  assert.match(script, /validate_display_proxy '\/display\/api\/display\/status'/);
  assert.match(script, /DISPLAY_CONFIG_NOT_READY/);
});

test('l’installateur complet utilise la readiness publique minimale', () => {
  const script = source();
  assert.match(script, /127\.0\.0\.1:3000\/api\/ready/);
  assert.doesNotMatch(script, /127\.0\.0\.1:3000\/status/);
});

test('l’installateur complet migre les credentials historiques sans les réinitialiser', () => {
  const scriptSource = source();
  const begin = scriptSource.indexOf('initialize_credentials_if_needed()');
  const end = scriptSource.indexOf('snapshot_wrapper_state()', begin);
  assert.ok(begin >= 0 && end > begin);

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'servercom-credentials-'));
  const credentialsDir = path.join(sandbox, 'var', 'lib', 'servercom', 'security');
  const credentialsFile = path.join(credentialsDir, 'credentials.json');
  const legacyCredentialsFile = path.join(sandbox, 'home', 'mlcomp', '.security', 'credentials.json');
  fs.mkdirSync(path.dirname(legacyCredentialsFile), { recursive: true });
  fs.writeFileSync(legacyCredentialsFile, 'credentials-historiques\\n', { mode: 0o600 });

  const initialize = scriptSource
    .slice(begin, end)
    .replace('install -d -o servercom -g servercom -m 0700', 'install -d -m 0700')
    .replace('install -o servercom -g servercom -m 0600', 'install -m 0600');
  const harness = `
set -eu
CREDENTIALS_DIR='${shellPath(credentialsDir)}'
CREDENTIALS_FILE='${shellPath(credentialsFile)}'
LEGACY_CREDENTIALS_FILE='${shellPath(legacyCredentialsFile)}'
RESET_CREDENTIALS=0
log() { :; }
install() {
  if [ "$1" = '-d' ]; then
    shift
    [ "$1" = '-m' ] && shift 2
    mkdir -p "$1"
    return 0
  fi
  [ "$1" = '-m' ] && shift 2
  cp "$1" "$2"
}
${initialize}
initialize_credentials_if_needed
`;
  const result = spawnSync('sh', ['-c', harness], { encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(credentialsFile, 'utf8'), 'credentials-historiques\\n');
  fs.rmSync(sandbox, { recursive: true, force: true });
});

test('le rollback du wrapper remonte en code 70 un échec critique de stop', () => {
  const scriptSource = source();
  const begin = scriptSource.indexOf('restore_snapshot_file()');
  const end = scriptSource.indexOf('require_command()', begin);
  assert.ok(begin >= 0 && end > begin);

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'servercom-wrapper-'));
  const stateDir = path.join(sandbox, 'state');
  const credentialsDir = path.join(sandbox, 'security');
  const credentialsFile = path.join(credentialsDir, 'credentials.json');
  const dropinDir = path.join(sandbox, 'dropins');
  const securityDropin = path.join(dropinDir, 'security-credentials.conf');
  const netconfDropin = path.join(dropinDir, 'netconf-host.conf');
  const fakeBin = path.join(sandbox, 'bin');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(credentialsDir, { recursive: true });
  fs.mkdirSync(dropinDir, { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'credentials.json'), 'ancien\n');
  fs.writeFileSync(path.join(stateDir, 'credentials-dir.present'), '');
  fs.writeFileSync(path.join(stateDir, 'credentials-dir.meta'), '700 0 0\n');
  fs.writeFileSync(credentialsFile, 'nouveau\n');

  for (const command of ['chown', 'chmod']) {
    fs.writeFileSync(path.join(fakeBin, command), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  fs.writeFileSync(path.join(fakeBin, 'systemctl'), '#!/bin/sh\n[ "$1" = stop ] && exit 1\nexit 0\n', { mode: 0o755 });

  let functions = scriptSource.slice(begin, end).replace(/^trap .*$/gm, '');
  functions = functions
    .replaceAll('/etc/systemd/system/serverCOM.service.d/security-credentials.conf', shellPath(securityDropin))
    .replaceAll('/etc/systemd/system/serverCOM.service.d/netconf-host.conf', shellPath(netconfDropin));
  const harness = `
set -u
SERVICE_NAME=serverCOM.service
CREDENTIALS_DIR='${shellPath(credentialsDir)}'
CREDENTIALS_FILE='${shellPath(credentialsFile)}'
LEGACY_CREDENTIALS_FILE='${shellPath(path.join(sandbox, 'legacy-credentials.json'))}'
WRAPPER_STATE_DIR='${shellPath(stateDir)}'
WRAPPER_MUTATED=1
WRAPPER_COMMITTED=0
WRAPPER_ROLLBACK_FAILED=0
CREDS_BACKUP_CREATED=
log() { printf '%s\\n' "$*" >&2; }
cleanup() { return 0; }
${functions}
on_exit 42
`;
  const result = spawnSync('sh', ['-c', harness], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
  });

  assert.equal(result.status, 70, result.stderr);
  assert.match(result.stderr, /ÉCHEC CRITIQUE DU ROLLBACK WRAPPER: arrêt du service/);
  assert.match(result.stderr, /rollback du wrapper est incomplet/);
  assert.equal(fs.readFileSync(credentialsFile, 'utf8'), 'ancien\n');
  fs.rmSync(sandbox, { recursive: true, force: true });
});
