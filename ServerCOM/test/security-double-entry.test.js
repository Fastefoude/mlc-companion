
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const installer = path.join(rootDir, 'installateur', 'install-servercom-complete.sh');

function source() {
  assert.ok(fs.existsSync(installer), 'installateur/install-servercom-complete.sh doit exister');
  return fs.readFileSync(installer, 'utf8');
}

// --- Security : double validation du mot de passe à la CRÉATION initiale (2026-12-09) -----
// Contrat : création via --security-password-stdin = DEUX lignes (mot de passe puis
// confirmation), écart = échec explicite (un pipe ne re-prompte pas) ; validation d'un
// mot de passe existant = UNE seule ligne ; mode TTY = double saisie avec re-boucle.

function passwordHarness({ passwordStdin = 0, mode = 'creation' } = {}) {
  const scriptSource = source();
  const begin = scriptSource.indexOf('read_security_password()');
  const end = scriptSource.indexOf('initialize_credentials_if_needed()', begin);
  assert.ok(begin >= 0 && end > begin, 'les fonctions de saisie du mot de passe doivent exister');

  // Les lectures TTY sont ramenées sur stdin/stdout pour piloter la boucle en test.
  const functions = scriptSource
    .slice(begin, end)
    .replaceAll(' </dev/tty', '')
    .replaceAll(' >/dev/tty', '');

  // mode 'validation' : le chemin « credentials existants » ne lit qu'UNE ligne.
  const tail = mode === 'validation'
    ? `
read_security_password
IFS= read -r LEFT_OVER || LEFT_OVER=
printf 'RESULT=%s\\n' "$SECURITY_PASSWORD"
printf 'LEFTOVER=%s\\n' "$LEFT_OVER"
`
    : `
read_security_password
confirm_security_password_creation
printf 'RESULT=%s\\n' "$SECURITY_PASSWORD"
`;

  return `
set -u
SECURITY_PASSWORD=
TTY_ECHO_DISABLED=0
PASSWORD_STDIN=${passwordStdin}
restore_tty() { :; }
stty() { :; }
fail() { printf 'ERREUR: %s\\n' "$*" >&2; exit 1; }
${functions}
${tail}`;
}

test('Security (TTY) : la création redemande les DEUX saisies quand elles diffèrent', () => {
  const result = spawnSync('sh', ['-c', passwordHarness()], {
    encoding: 'utf8',
    input: 'Premier\nDifferent\nSecond\nSecond\n',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RESULT=Second/);
  assert.equal((result.stdout.match(/Les deux saisies different/g) || []).length, 1);
  assert.doesNotMatch(result.stdout, /RESULT=Premier/);
  assert.doesNotMatch(result.stdout, /RESULT=Different/);
});

test('Security (TTY) : une confirmation identique termine sans boucle', () => {
  const result = spawnSync('sh', ['-c', passwordHarness()], {
    encoding: 'utf8',
    input: 'Identique\nIdentique\n',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RESULT=Identique/);
  assert.doesNotMatch(result.stdout, /Les deux saisies different/);
});

test('Security (stdin, création) : deux lignes identiques sont acceptées sans prompt', () => {
  const result = spawnSync('sh', ['-c', passwordHarness({ passwordStdin: 1 })], {
    encoding: 'utf8',
    input: 'DepuisStdin\nDepuisStdin\n',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RESULT=DepuisStdin/);
  assert.doesNotMatch(result.stdout, /Confirmation du mot de passe/);
});

test('Security (stdin, création) : un écart entre les deux lignes échoue explicitement', () => {
  const result = spawnSync('sh', ['-c', passwordHarness({ passwordStdin: 1 })], {
    encoding: 'utf8',
    input: 'DepuisStdin\nFauteDeFrappe\n',
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ERREUR: .*diff[eè]rent/i);
  assert.doesNotMatch(result.stdout, /RESULT=/);
});

test('Security (stdin, création) : une confirmation absente échoue explicitement', () => {
  const result = spawnSync('sh', ['-c', passwordHarness({ passwordStdin: 1 })], {
    encoding: 'utf8',
    input: 'DepuisStdin\n',
  });

  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /ERREUR: .*confirmation/i);
  assert.doesNotMatch(result.stdout, /RESULT=/);
});

test('Security (stdin, validation) : une seule ligne consommée, sans confirmation', () => {
  const result = spawnSync('sh', ['-c', passwordHarness({ passwordStdin: 1, mode: 'validation' })], {
    encoding: 'utf8',
    input: 'Existant\nResteIntact\n',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RESULT=Existant/);
  assert.match(result.stdout, /LEFTOVER=ResteIntact/);
  assert.doesNotMatch(result.stdout, /Confirmation du mot de passe/);
});

test('Security : la confirmation n’est demandée qu’en création, jamais en validation', () => {
  const scriptSource = source();
  const begin = scriptSource.indexOf('initialize_credentials_if_needed()');
  const end = scriptSource.indexOf('snapshot_wrapper_state()', begin);
  assert.ok(begin >= 0 && end > begin);

  const body = scriptSource.slice(begin, end);
  const earlyReturn = body.indexOf('return 0');
  const confirmation = body.indexOf('confirm_security_password_creation');

  assert.ok(earlyReturn >= 0, 'la branche « credentials déjà présents » doit sortir tôt');
  assert.ok(confirmation > earlyReturn, 'la confirmation doit être APRÈS la sortie « credentials existants »');
  assert.match(scriptSource, /confirm_security_password_creation\(\)[\s\S]*while :; do/);
});

test('Security : l’aide documente le contrat stdin (deux lignes en création)', () => {
  const scriptSource = source();
  const usage = scriptSource.slice(scriptSource.indexOf('usage()'), scriptSource.indexOf('log()'));
  assert.match(usage, /--security-password-stdin/);
  assert.match(usage, /deux lignes/i);
});
