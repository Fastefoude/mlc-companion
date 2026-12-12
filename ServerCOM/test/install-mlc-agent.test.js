const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const rootDir = path.resolve(__dirname, '..');
const installer = path.join(rootDir, 'installateur', 'install-mlc-agent.sh');
// L'agent est livré dans l'artefact ServerCOM : l'installateur lit par défaut
// /opt/ServerCOM/mlc-agent, soit exactement ce dossier une fois déployé.
const agentSource = path.join(rootDir, 'mlc-agent');

function sandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-agent-install-'));
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const visudoLog = path.join(base, 'visudo.log');
  fs.writeFileSync(
    path.join(bin, 'visudo'),
    `#!/bin/sh\necho "$@" >> '${visudoLog}'\nexit \${MLC_TEST_VISUDO_EXIT:-0}\n`,
    { mode: 0o755 },
  );
  return { base, bin, target: path.join(base, 'root'), visudoLog };
}

function run(area, { args = [], env = {} } = {}) {
  return spawnSync('sh', [installer, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: 30000,
    env: {
      PATH: `${area.bin}:${process.env.PATH}`,
      MLC_AGENT_INSTALL_TEST_MODE: '1',
      MLC_AGENT_INSTALL_ROOT: area.target,
      MLC_AGENT_SOURCE_DIR: agentSource,
      MLC_AGENT_VISUDO: path.join(area.bin, 'visudo'),
      MLC_AGENT_NODE: process.execPath,
      ...env,
    },
  });
}

function exists(target) {
  return fs.existsSync(target);
}

test('l installateur agent expose une aide sans root et annonce --apply', () => {
  assert.ok(fs.existsSync(installer), 'installateur/install-mlc-agent.sh doit exister');
  const result = spawnSync('sh', [installer, '--help'], { cwd: rootDir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage:.*install-mlc-agent\.sh/);
  assert.match(result.stdout, /--apply/);
  assert.match(result.stdout, /Plan par défaut/);
});

test('le plan par défaut n installe rien et annonce les artefacts', () => {
  const area = sandbox();
  try {
    const result = run(area);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stdout, /install -m 0440 .*mlc-agent\.conf/);
    assert.match(result.stdout, /mlc-agent\.service/);
    assert.match(result.stdout, /var\/lib\/mlc-agent\/staging/);
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), false);
    assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false);
    assert.equal(exists(path.join(area.target, 'etc/systemd/system/mlc-agent.service')), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('le harness refuse une racine de production', () => {
  const area = sandbox();
  try {
    for (const installRoot of ['', '/', '/opt', '/opt/mlc-agent', '/usr', '/etc', '/var/lib']) {
      const result = run(area, { args: ['--apply'], env: { MLC_AGENT_INSTALL_ROOT: installRoot } });
      assert.notEqual(result.status, 0, `racine interdite acceptée: ${installRoot}`);
      assert.match(result.stderr, /mode de test/i);
    }
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('une source incomplète est refusée avant toute écriture', () => {
  const area = sandbox();
  try {
    const result = run(area, {
      args: ['--apply'],
      env: { MLC_AGENT_SOURCE_DIR: path.join(area.base, 'absent') },
    });
    assert.equal(result.status, 5);
    assert.match(result.stderr, /source manquante/);
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('un artefact pré-bundlé incomplet est refusé avant toute écriture', () => {
  const area = sandbox();
  try {
    const incompleteSource = path.join(area.base, 'agent-incomplet');
    fs.cpSync(agentSource, incompleteSource, { recursive: true });
    fs.rmSync(path.join(incompleteSource, 'node_modules', 'reflect-metadata'), { recursive: true, force: true });

    const result = run(area, {
      args: ['--apply'],
      env: { MLC_AGENT_SOURCE_DIR: incompleteSource },
    });

    assert.equal(result.status, 5, result.stderr);
    assert.match(result.stderr, /dépendance pré-bundlée manquante|source manquante/);
    assert.equal(exists(path.join(area.target, 'usr/local/lib/mlc-agent')), false);
    assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('un artefact pré-bundlé altéré est refusé avant toute écriture', () => {
  const area = sandbox();
  try {
    const alteredSource = path.join(area.base, 'agent-altered');
    fs.cpSync(agentSource, alteredSource, { recursive: true });
    fs.appendFileSync(path.join(alteredSource, 'src', 'main.mjs'), '\\n// altération de test\\n');

    const result = run(area, {
      args: ['--apply'],
      env: { MLC_AGENT_SOURCE_DIR: alteredSource },
    });

    assert.equal(result.status, 5, result.stderr);
    assert.match(result.stderr, /intégrité de l'artefact pré-bundlé invalide/);
    assert.equal(exists(path.join(area.target, 'usr/local/lib/mlc-agent')), false);
    assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('un visudo négatif bloque toute publication', () => {
  const area = sandbox();
  try {
    const result = run(area, { args: ['--apply'], env: { MLC_TEST_VISUDO_EXIT: '1' } });
    assert.equal(result.status, 4);
    assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false);
    assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl')), false);
    assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-configctl')), false);
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), false);
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-agent-configctl')), false);
    assert.equal(exists(path.join(area.target, 'etc/mlc-agent/agent.json')), false);
    assert.equal(exists(path.join(area.target, 'usr/local/lib/mlc-agent/src/main.mjs')), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('apply installe arbre, helpers, règles et unité sans toucher serverCOM', () => {
  const area = sandbox();
  try {
    const result = run(area, { args: ['--apply'] });
    assert.equal(result.status, 0, result.stderr);

    const lib = path.join(area.target, 'usr/local/lib/mlc-agent');
    assert.equal(exists(path.join(lib, 'src/main.mjs')), true);
    assert.equal(exists(path.join(lib, 'helper/mlc-agent-servicectl.mjs')), true);
    assert.equal(exists(path.join(lib, 'package.json')), true);
    assert.equal(exists(path.join(lib, 'node_modules', 'reflect-metadata', 'package.json')), true);
    assert.equal(exists(path.join(lib, 'node_modules', '@peculiar', 'x509', 'package.json')), true);
    const resolution = spawnSync(process.execPath, [
      '--input-type=module',
      '--eval',
      `import(${JSON.stringify(pathToFileURL(path.join(lib, 'src', 'identity.mjs')).href)}).then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); })`,
    ], { encoding: 'utf8' });
    assert.equal(resolution.status, 0, resolution.stderr);
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), true);
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-agent-servicectl.mjs')), true);
    assert.equal(exists(path.join(area.target, 'usr/local/src/helper-arguments.mjs')), true);

    const rule = fs.readFileSync(path.join(area.target, 'etc/sudoers.d/mlc-agent'), 'utf8');
    assert.match(rule, /^mlc-agent ALL=\(root\) NOPASSWD: NOEXEC: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-centralctl\.mjs$/m);
    const serviceRule = fs.readFileSync(path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl'), 'utf8');
    assert.match(serviceRule, /mlc-agent-servicectl\.mjs$/m);
    assert.equal(serviceRule.includes('/usr/bin/systemctl'), false);

    const unit = fs.readFileSync(path.join(area.target, 'etc/systemd/system/mlc-agent.service'), 'utf8');
    assert.match(unit, /^User=mlc-agent$/m);
    assert.match(unit, /^NoNewPrivileges=yes$/m);

    assert.equal(exists(path.join(area.target, 'var/lib/mlc-agent/staging')), true);
    assert.equal(exists(path.join(area.target, 'var/lib/mlc-agent/operations')), true);

    // Frontière de configuration (UI ServerCOM) installée par la même procédure.
    const configctlLib = path.join(area.target, 'usr/local/lib/mlc-agent-configctl');
    for (const file of ['mlc-agent-configctl.js', 'privileged-helper.js', 'config-projection-store.js', 'source-address.js']) {
      assert.equal(exists(path.join(configctlLib, file)), true, `helper configctl manquant : ${file}`);
    }
    assert.equal(exists(path.join(area.target, 'usr/local/sbin/mlc-agent-configctl')), true);
    const configctlRule = fs.readFileSync(path.join(area.target, 'etc/sudoers.d/mlc-agent-configctl'), 'utf8');
    assert.match(configctlRule, /^servercom ALL=\(root\) NOPASSWD: \/usr\/local\/sbin\/mlc-agent-configctl read-projection, \/usr\/local\/sbin\/mlc-agent-configctl update-configuration, \/usr\/local\/sbin\/mlc-agent-configctl install-bootstrap, \/usr\/local\/sbin\/mlc-agent-configctl verify-reboot-token, \/usr\/local\/sbin\/mlc-agent-configctl verify-realtime-variables-token$/m);
    const realtimeToken = fs.readFileSync(path.join(area.target, 'etc/mlc-agent/realtime-variables-token'), 'utf8');
    assert.match(realtimeToken, /^[a-f0-9]{64}$/);
    assert.equal(configctlRule.includes('systemctl'), false);

    // Redémarrage de l'agent délégué au compte servercom : un sous-verbe unique.
    const servicectlRule = fs.readFileSync(path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl-servercom'), 'utf8');
    assert.match(servicectlRule, /^servercom ALL=\(root\) NOPASSWD: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-agent-servicectl\.mjs restart$/m);
    assert.equal(servicectlRule.includes('*'), false, 'aucun générique dans la règle');
    assert.equal(servicectlRule.includes('systemctl'), false);

    // Configuration non secrète v1 créée par défaut : agent désactivé, URL non résolvable,
    // frontière reboot ouverte par défaut (décision administrateur).
    const configPath = path.join(area.target, 'etc/mlc-agent/agent.json');
    const configuration = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(configuration, {
      formatVersion: 1,
      enabled: false,
      rebootEnabled: true,
      central: { baseUrl: 'https://mlc-central.invalid' },
    });
    // Le mode POSIX exact n'est significatif que sur Linux : le harness Windows
    // ne restitue pas 0640 via statSync, il valide donc seulement le contenu.
    if (process.platform === 'linux') {
      assert.equal(fs.statSync(configPath).mode & 0o777, 0o640);
    }

    // Cohérence unité ↔ arborescence installée : ExecStart doit exister réellement.
    const execStart = unit.split('\n').map((line) => line.trim())
      .find((line) => line.startsWith('ExecStart='));
    const execTarget = execStart.split(' ').pop();
    assert.equal(execTarget, '/usr/local/lib/mlc-agent/src/main.mjs');
    assert.equal(exists(path.join(area.target, execTarget.replace(/^\//, ''))), true,
      'ExecStart pointe vers un fichier absent de l arborescence installée');

    const log = fs.readFileSync(area.visudoLog, 'utf8');
    assert.equal(log.includes(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false, 'visudo doit valider une copie temporaire');

    const plan = fs.readFileSync(path.join(rootDir, 'installateur', 'install-servercom.sh'), 'utf8');
    assert.equal(plan.includes('serverCOM.service'), true);
    const agentInstaller = fs.readFileSync(installer, 'utf8');
    assert.equal(/systemctl\s+(stop|restart|disable)\s+serverCOM/.test(agentInstaller), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('apply est idempotent et préserve une règle préexistante non liée', () => {
  const area = sandbox();
  try {
    const other = path.join(area.target, 'etc/sudoers.d/mlc-networkctl');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, 'sentinelle\n');

    const first = run(area, { args: ['--apply'] });
    assert.equal(first.status, 0, first.stderr);
    const rulePath = path.join(area.target, 'etc/sudoers.d/mlc-agent');
    const ruleBody = fs.readFileSync(rulePath, 'utf8');

    const second = run(area, { args: ['--apply'] });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(fs.readFileSync(rulePath, 'utf8'), ruleBody);
    assert.equal(fs.readFileSync(other, 'utf8'), 'sentinelle\n');
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('--central-url écrit une configuration canonique désactivée avec reboot actif', () => {
  const area = sandbox();
  try {
    const result = run(area, { args: ['--apply', '--central-url', 'https://mlc-central.lan:8780/'] });
    assert.equal(result.status, 0, result.stderr);

    const configuration = JSON.parse(
      fs.readFileSync(path.join(area.target, 'etc/mlc-agent/agent.json'), 'utf8'),
    );
    assert.deepEqual(configuration, {
      formatVersion: 1,
      enabled: false,
      rebootEnabled: true,
      central: { baseUrl: 'https://mlc-central.lan:8780' },
    });
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('une URL centrale non HTTPS, avec identifiant ou avec chemin est refusée avant écriture', () => {
  const area = sandbox();
  try {
    for (const url of [
      'http://mlc-central.lan',
      'https://user:secret@mlc-central.lan',
      'https://mlc-central.lan/admin',
      'https://mlc-central.lan/?x=1',
      'ftp://mlc-central.lan',
      'https://',
    ]) {
      const result = run(area, { args: ['--apply', '--central-url', url] });
      assert.notEqual(result.status, 0, `URL acceptée à tort : ${url}`);
      assert.equal(exists(path.join(area.target, 'etc/mlc-agent/agent.json')), false);
      assert.equal(exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false);
    }
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('une configuration existante est préservée intégralement à la réinstallation', () => {
  const area = sandbox();
  try {
    const configPath = path.join(area.target, 'etc/mlc-agent/agent.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const operator = '{"formatVersion":1,"enabled":true,"central":{"baseUrl":"https://central.exploitation.lan"}}';
    fs.writeFileSync(configPath, `${operator}\n`, { mode: 0o640 });

    const result = run(area, { args: ['--apply', '--central-url', 'https://autre.invalid'] });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(configPath, 'utf8'), `${operator}\n`);
    assert.match(result.stdout, /configuration existante préservée/);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

function treeFingerprint(root) {
  const entries = [];
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const absolute = path.join(entry.parentPath, entry.name);
    entries.push([
      path.relative(root, absolute).split(path.sep).join('/'),
      createHash('sha256').update(fs.readFileSync(absolute)).digest('hex'),
    ]);
  }
  return entries.sort(([left], [right]) => left.localeCompare(right));
}

test('un échec cp post-préflight restaure intégralement l arbre agent antérieur', () => {
  const area = sandbox();
  try {
    const first = run(area, { args: ['--apply'] });
    assert.equal(first.status, 0, first.stderr);

    const lib = path.join(area.target, 'usr/local/lib/mlc-agent');
    fs.writeFileSync(path.join(lib, 'src', 'rollback-sentinel.txt'), 'ancienne source\n');
    fs.writeFileSync(path.join(lib, 'helper', 'rollback-sentinel.txt'), 'ancien helper\n');
    const before = treeFingerprint(lib);

    fs.writeFileSync(path.join(area.bin, 'cp'), `#!/bin/sh
if [ "$1" = '-R' ]; then
  echo 'échec cp injecté après préflight' >&2
  exit 1
fi
exec /usr/bin/cp "$@"
`, { mode: 0o755 });
    const second = run(area, { args: ['--apply'] });

    assert.equal(second.status, 7, second.stderr);
    assert.match(second.stderr, /échec — fichiers restaurés/);
    assert.deepEqual(treeFingerprint(lib), before);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

test('un échec cp post-préflight lors de la première installation ne publie pas d arbre agent', () => {
  const area = sandbox();
  try {
    fs.writeFileSync(path.join(area.bin, 'cp'), `#!/bin/sh
if [ "$1" = '-R' ]; then
  echo 'échec cp injecté après préflight' >&2
  exit 1
fi
exec /usr/bin/cp "$@"
`, { mode: 0o755 });

    const result = run(area, { args: ['--apply'] });

    assert.equal(result.status, 7, result.stderr);
    assert.match(result.stderr, /échec — fichiers restaurés/);
    assert.equal(exists(path.join(area.target, 'usr/local/lib/mlc-agent')), false);
  } finally {
    fs.rmSync(area.base, { recursive: true, force: true });
  }
});

const posixPermissionFixture = path.join(rootDir, 'test', 'fixtures', 'verify-mlc-agent-posix-permissions.sh');
const dockerCheck = spawnSync('docker', ['image', 'inspect', 'node:20-alpine'], { encoding: 'utf8', timeout: 30000 });

test('un conteneur Linux prouve les permissions POSIX de l arbre agent sous mlc-agent', {
  skip: dockerCheck.status === 0 ? false : 'image Docker locale node:20-alpine indisponible',
}, () => {
  const result = spawnSync('docker', [
    'run', '--rm', '--network', 'none',
    '--mount', `type=bind,src=${rootDir},dst=/project,readonly`,
    'node:20-alpine', 'sh', '/project/test/fixtures/verify-mlc-agent-posix-permissions.sh',
  ], { encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
