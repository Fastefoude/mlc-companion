import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.join(HERE, '..')
const SCRIPT = path.join(REPO, 'scripts', 'lancer-mlc-centrale.ps1')

const PWSH = process.platform === 'win32' ? 'pwsh' : null

function envContent({ tls = false } = {}) {
  const lines = [
    '# environnement local de développement (ne pas committer)',
    'MLC_DATABASE_URL=postgresql://mlc_central_login:secret@127.0.0.1:5432/mlc_central',
    'MLC_OPERATOR_CREDENTIALS_FILE=C:\\secrets\\operator.json',
    'MLC_ARTIFACT_STORAGE_ROOT=C:\\data\\artifacts',
    'MLC_POSTGRES_PASSWORD_FILE=C:\\secrets\\postgres_password',
  ]
  if (tls) {
    lines.push(
      'MLC_HTTPS_SERVER_CERTIFICATE_FILE=C:\\secrets\\server.crt',
      'MLC_HTTPS_SERVER_PRIVATE_KEY_FILE=C:\\secrets\\server.key',
      'MLC_ENROLLMENT_CA_CERTIFICATE_FILE=C:\\secrets\\ca.crt',
      'MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE=C:\\secrets\\ca.key',
    )
  }
  return `${lines.join('\n')}\n`
}

async function sandbox() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'mlc-lanceur-'))
  const bin = path.join(base, 'bin')
  await fs.mkdir(bin, { recursive: true })
  const log = path.join(base, 'calls.log')
  const envFile = path.join(base, 'dev.env')
  await fs.writeFile(envFile, envContent())

  // Faux docker/npm : journalisent leurs arguments, ne touchent à rien.
  await fs.writeFile(path.join(bin, 'fake-docker.cmd'), [
    '@echo off',
    `echo docker %*>>"${log}"`,
    'echo healthy',
    'exit /b 0',
  ].join('\r\n'))
  await fs.writeFile(path.join(bin, 'fake-npm.cmd'), [
    '@echo off',
    `echo npm %*>>"${log}"`,
    'exit /b 0',
  ].join('\r\n'))

  return {
    base,
    bin,
    log,
    envFile,
    docker: path.join(bin, 'fake-docker.cmd'),
    npm: path.join(bin, 'fake-npm.cmd'),
    dispose: () => fs.rm(base, { recursive: true, force: true }),
  }
}

function run(area, extraArgs = []) {
  return spawnSync(
    PWSH,
    ['-NoProfile', '-NonInteractive', '-File', SCRIPT, '-EnvFile', area.envFile, '-DockerExe', area.docker, '-NpmExe', area.npm, ...extraArgs],
    { cwd: REPO, encoding: 'utf8', timeout: 120000 },
  )
}

// La sortie console Windows n'est pas garantie en UTF-8 : on compare sans accents.
function flat(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u2014/g, '-')
}

const skip = PWSH === null ? 'PowerShell requis (Windows)' : false

test('le lanceur affiche un plan complet en -DryRun sans rien exécuter', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = run(area, ['-DryRun'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(flat(result), /ecoute\s+: http:\/\/127\.0\.0\.1:8780/)
    assert.match(result.stdout, /docker compose up -d postgres/)
    assert.match(result.stdout, /npm run db:migrate/)
    assert.match(flat(result), /PLAN SEUL/)
    await assert.rejects(fs.lstat(path.join(area.base, 'calls.log')), { code: 'ENOENT' })
  } finally {
    await area.dispose()
  }
})

test('le lanceur refuse un fichier d environnement absent', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = spawnSync(PWSH, ['-NoProfile', '-File', SCRIPT, '-EnvFile', path.join(area.base, 'absent.env'), '-DryRun'], {
      cwd: REPO, encoding: 'utf8', timeout: 60000,
    })
    assert.notEqual(result.status, 0)
    assert.match(flat(result), /fichier d'environnement absent/)
  } finally {
    await area.dispose()
  }
})

test('le lanceur refuse un fichier d environnement situé dans le dépôt', { skip }, async () => {
  const inside = path.join(REPO, '.env-test-interdit')
  await fs.writeFile(inside, envContent())
  try {
    const result = spawnSync(PWSH, ['-NoProfile', '-File', SCRIPT, '-EnvFile', inside, '-DryRun'], {
      cwd: REPO, encoding: 'utf8', timeout: 60000,
    })
    assert.notEqual(result.status, 0)
    assert.match(flat(result), /ne doit pas etre dans le depot/)
  } finally {
    await fs.rm(inside, { force: true })
  }
})

test('le lanceur refuse un bind non-loopback sans TLS', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = run(area, ['-DryRun', '-ListenHost', '0.0.0.0'])
    assert.notEqual(result.status, 0)
    assert.match(flat(result), /sans TLS/)
  } finally {
    await area.dispose()
  }
})

test('le lanceur accepte un bind non-loopback lorsque TLS est configuré', { skip }, async () => {
  const area = await sandbox()
  try {
    await fs.writeFile(area.envFile, envContent({ tls: true }))
    const result = run(area, ['-DryRun', '-ListenHost', '0.0.0.0', '-Port', '8443'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(flat(result), /ecoute\s+: https:\/\/0\.0\.0\.0:8443/)
  } finally {
    await area.dispose()
  }
})

test('le lanceur refuse une clé obligatoire manquante sans afficher de secret', { skip }, async () => {
  const area = await sandbox()
  try {
    await fs.writeFile(area.envFile, 'MLC_DATABASE_URL=postgresql://x:y@127.0.0.1:5432/z\n')
    const result = run(area, ['-DryRun'])
    assert.notEqual(result.status, 0)
    assert.match(flat(result), /MLC_OPERATOR_CREDENTIALS_FILE/)
    assert.equal(flat(result).includes('postgresql://x:y'), false)
  } finally {
    await area.dispose()
  }
})

test('-PrepareOnly démarre PostgreSQL, migre, ne lance pas le serveur et laisse la base active', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = run(area, ['-PrepareOnly'])
    assert.equal(result.status, 0, result.stdout + result.stderr)

    const calls = (await fs.readFile(area.log, 'utf8')).trim().split(/\r?\n/)
    assert.deepEqual(calls[0].startsWith('docker compose -f'), true)
    assert.match(calls[0], /up -d postgres/)
    assert.equal(calls.some((line) => line === 'npm run db:migrate'), true)
    assert.equal(calls.some((line) => line === 'npm start'), false, 'le serveur ne doit pas être lancé')
    assert.equal(calls.some((line) => /compose .*stop/.test(line)), false, 'PostgreSQL doit rester actif')
    assert.match(flat(result), /preparation terminee/)
  } finally {
    await area.dispose()
  }
})

test('une session complète démarre, migre, lance le serveur puis arrête PostgreSQL', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = run(area)
    assert.equal(result.status, 0, result.stdout + result.stderr)

    const calls = (await fs.readFile(area.log, 'utf8')).trim().split(/\r?\n/)
    assert.match(calls[0], /up -d postgres/)
    assert.equal(calls.some((line) => line === 'npm run db:migrate'), true)
    assert.equal(calls.some((line) => line === 'npm start'), true)
    assert.equal(calls.some((line) => /compose .*stop postgres/.test(line)), true, 'PostgreSQL doit être arrêté en fin de session')
    assert.match(flat(result), /session terminee/)
  } finally {
    await area.dispose()
  }
})

test('-KeepPostgres laisse la base active après la session', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = run(area, ['-KeepPostgres'])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const calls = (await fs.readFile(area.log, 'utf8')).trim().split(/\r?\n/)
    assert.equal(calls.some((line) => /compose .*stop/.test(line)), false)
    assert.match(flat(result), /PostgreSQL laisse actif/)
  } finally {
    await area.dispose()
  }
})
