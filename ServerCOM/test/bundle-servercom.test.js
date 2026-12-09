'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const bundleScript = path.join(rootDir, 'scripts', 'bundle-servercom.sh');

function nativePath(value) {
  return value.replaceAll('\\', '/');
}

function readBundleScript() {
  assert.ok(fs.existsSync(bundleScript), 'scripts/bundle-servercom.sh doit exister');
  return fs.readFileSync(bundleScript, 'utf8');
}

function git(repo, args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-C', nativePath(repo), ...args],
    { encoding: 'utf8' }
  ).trim();
}

/**
 * Construit un faux dépôt distant minimal : arbre ServerCOM + mlc-agent complets,
 * une dépendance `file:` (aucun accès réseau pendant `npm ci`), et un tag.
 */
function makeFixtureRepository({ tag = 'v0.0.1' } = {}) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-bundle-fixture-'));
  const repoDir = path.join(workDir, 'repo');
  const servercomDir = path.join(repoDir, 'ServerCOM');
  const agentDir = path.join(servercomDir, 'mlc-agent');
  const vendorDepDir = path.join(servercomDir, 'vendor', 'dep');

  fs.mkdirSync(path.join(servercomDir, 'installateur'), { recursive: true });
  fs.mkdirSync(path.join(agentDir, 'src'), { recursive: true });
  fs.mkdirSync(vendorDepDir, { recursive: true });

  fs.writeFileSync(path.join(servercomDir, 'index.js'), 'module.exports = {};\n');
  fs.writeFileSync(
    path.join(servercomDir, 'package.json'),
    JSON.stringify({ name: 'fixture-servercom', version: '4.0.0', dependencies: { dep: 'file:./vendor/dep' } }, null, 2)
  );
  fs.writeFileSync(
    path.join(servercomDir, 'installateur', 'install-servercom.sh'),
    '#!/bin/sh\necho fixture\n'
  );
  fs.writeFileSync(
    path.join(servercomDir, 'installateur', 'install-servercom-complete.sh'),
    '#!/bin/sh\necho fixture\n'
  );
  fs.writeFileSync(path.join(vendorDepDir, 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
  fs.writeFileSync(path.join(vendorDepDir, 'index.js'), 'module.exports = 1;\n');

  fs.writeFileSync(
    path.join(agentDir, 'package.json'),
    JSON.stringify({ name: 'fixture-agent', version: '1.0.0', dependencies: { dep: 'file:../vendor/dep' } }, null, 2)
  );
  fs.writeFileSync(path.join(agentDir, 'src', 'main.mjs'), 'export const ok = true;\n');

  for (const directory of [servercomDir, agentDir]) {
    const install = spawnSync('npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], {
      cwd: directory,
      encoding: 'utf8',
      shell: true,
    });
    assert.equal(install.status, 0, `génération du lockfile: ${install.stdout}\n${install.stderr}`);
  }

  git(repoDir, ['init', '-q']);
  git(repoDir, ['checkout', '-q', '-b', 'main']);
  git(repoDir, ['add', '-A']);
  git(repoDir, ['commit', '-q', '-m', 'fixture']);
  if (tag) git(repoDir, ['tag', tag]);
  const commit = git(repoDir, ['rev-parse', 'HEAD']);

  return { workDir, repoDir, commit };
}

function runBundle(args, env) {
  return spawnSync('sh', [bundleScript, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('package.json expose npm run bundle vers le script de bundle', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts.bundle, 'sh scripts/bundle-servercom.sh');
});

test('le bundle vérifie le tag distant, l’arbre propre et l’empreinte SHA-256', () => {
  const script = readBundleScript();

  assert.match(script, /ls-remote[^\n]*refs\/tags/);
  assert.match(script, /status --porcelain/);
  assert.match(script, /sha256sum/);
  assert.match(script, /depth 1/);
  assert.match(script, /npm ci/);
  assert.doesNotMatch(script, /^\s*npm\s+(install|update)\b/m);
  assert.doesNotMatch(script, /\bzip\b/);
});

test('le bundle produit l’archive complète et son empreinte depuis un clone du tag', async (t) => {
  const fixture = makeFixtureRepository();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-bundle-out-'));
  t.after(() => {
    fs.rmSync(fixture.workDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const result = runBundle(['v0.0.1'], {
    SERVERCOM_BUNDLE_REPO: nativePath(fixture.repoDir),
    SERVERCOM_BUNDLE_OUT: outDir,
    SERVERCOM_BUNDLE_EXPECT_COMMIT: fixture.commit,
  });

  assert.equal(result.status, 0, `bundle en échec: ${result.stdout}\n${result.stderr}`);

  const archives = fs.readdirSync(outDir).filter((name) => name.endsWith('.tar.gz'));
  const checksums = fs.readdirSync(outDir).filter((name) => name.endsWith('.tar.gz.sha256'));
  assert.equal(archives.length, 1, `archives: ${archives.join(', ')}`);
  assert.equal(checksums.length, 1, `empreintes: ${checksums.join(', ')}`);

  const archivePath = path.join(outDir, archives[0]);
  const listing = execFileSync('tar', ['--force-local', '-tzf', nativePath(archivePath)], { encoding: 'utf8' });
  assert.match(listing, /ServerCOM\/index\.js/);
  assert.match(listing, /ServerCOM\/node_modules\/dep\/package\.json/);
  assert.match(listing, /ServerCOM\/mlc-agent\/src\/main\.mjs/);
  assert.match(listing, /ServerCOM\/mlc-agent\/node_modules\/dep\/package\.json/);

  const checksumFile = fs.readFileSync(path.join(outDir, checksums[0]), 'utf8').trim();
  const digest = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
  assert.match(checksumFile, new RegExp(`^${digest}\\s+${archives[0].replaceAll('.', '\\.')}$`));
});

test('le bundle échoue explicitement si le tag est absent du dépôt distant', async (t) => {
  const fixture = makeFixtureRepository({ tag: null });
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-bundle-out-'));
  t.after(() => {
    fs.rmSync(fixture.workDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const result = runBundle(['v0.0.1'], {
    SERVERCOM_BUNDLE_REPO: nativePath(fixture.repoDir),
    SERVERCOM_BUNDLE_OUT: outDir,
    SERVERCOM_BUNDLE_EXPECT_COMMIT: fixture.commit,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tag v0\.0\.1 absent/i);
  assert.deepEqual(fs.readdirSync(outDir), []);
});

test('le bundle refuse un tag qui ne pointe pas sur la base attendue', async (t) => {
  const fixture = makeFixtureRepository();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-bundle-out-'));
  t.after(() => {
    fs.rmSync(fixture.workDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const result = runBundle(['v0.0.1'], {
    SERVERCOM_BUNDLE_REPO: nativePath(fixture.repoDir),
    SERVERCOM_BUNDLE_OUT: outDir,
    SERVERCOM_BUNDLE_EXPECT_COMMIT: '0000000000000000000000000000000000000000',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ne pointe pas sur|attendue?/i);
  assert.deepEqual(fs.readdirSync(outDir), []);
});
