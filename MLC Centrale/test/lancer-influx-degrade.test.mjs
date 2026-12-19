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
const skip = PWSH === null ? 'PowerShell requis (Windows)' : false

function envContent({ influx = false } = {}) {
  const lines = [
    'MLC_DATABASE_URL=postgresql://fixture:***@127.0.0.1:5432/mlc_central',
    'MLC_OPERATOR_CREDENTIALS_FILE=C:\\fixture\\operator.json',
    'MLC_ARTIFACT_STORAGE_ROOT=C:\\fixture\\artifacts',
    'MLC_POSTGRES_PASSWORD_FILE=C:\\fixture\\postgres_password',
  ]
  if (influx) {
    lines.push(
      'MLC_INFLUX_ADMIN_PASSWORD_FILE=C:\\fixture\\INFLUX-PRIVATE-REFERENCE',
      'MLC_INFLUX_EVENTS_TOKEN_FILE=C:\\fixture\\INFLUX-PRIVATE-REFERENCE',
    )
  }
  return `${lines.join('\n')}\n`
}

async function sandbox({ influx = false, influxUpFails = false, influxState = 'running' } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'mlc-influx-fixture-'))
  const bin = path.join(base, 'bin')
  const log = path.join(base, 'calls.log')
  const envFile = path.join(base, 'fixture.env')
  await fs.mkdir(bin, { recursive: true })
  await fs.writeFile(envFile, envContent({ influx }))
  const docker = path.join(bin, 'fake-docker.cmd')
  const npm = path.join(bin, 'fake-npm.cmd')
  await fs.writeFile(docker, [
    '@echo off',
    `echo docker %*>>"${log}"`,
    'echo %*| findstr /C:"up -d influxdb" >nul && exit /b ' + (influxUpFails ? '17' : '0'),
    'echo %*| findstr /C:"ps --format {{.State}} influxdb" >nul && (echo ' + influxState + '& exit /b 0)',
    'echo healthy',
    'exit /b 0',
  ].join('\r\n'))
  await fs.writeFile(npm, ['@echo off', `echo npm %*>>"${log}"`, 'exit /b 0'].join('\r\n'))
  return { base, log, envFile, docker, npm, dispose: () => fs.rm(base, { recursive: true, force: true }) }
}

function run(area) {
  const escape = (value) => `'${String(value).replaceAll("'", "''")}'`
  const invocation = `& ${escape(SCRIPT)} -EnvFile ${escape(area.envFile)} -DockerExe ${escape(area.docker)} -NpmExe ${escape(area.npm)} -PortProbe { param($port) @() }`
  return spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', invocation], {
    cwd: REPO, encoding: 'utf8', timeout: 120000,
  })
}

function flat(result) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

async function calls(area) {
  return (await fs.readFile(area.log, 'utf8')).trim().split(/\r?\n/)
}

test('les références Influx absentes ne bloquent pas Centrale et signalent le mode dégradé', { skip }, async () => {
  const area = await sandbox()
  try {
    const result = run(area)
    assert.equal(result.status, 0, flat(result))
    const logged = await calls(area)
    assert.match(logged[0], /up -d postgres$/)
    assert.equal(logged.some((line) => /influxdb/.test(line)), false)
    assert.equal(logged.includes('npm run db:migrate'), true)
    assert.equal(logged.includes('npm start'), true)
    assert.match(flat(result), /mode degrade.*InfluxDB non demarre/)
  } finally {
    await area.dispose()
  }
})

test('un échec de démarrage Influx ne bloque pas PostgreSQL, migrations ni Centrale', { skip }, async () => {
  const area = await sandbox({ influx: true, influxUpFails: true })
  try {
    const result = run(area)
    assert.equal(result.status, 0, flat(result))
    const logged = await calls(area)
    assert.match(logged[0], /up -d postgres$/)
    assert.equal(logged.some((line) => /up -d influxdb$/.test(line)), true)
    assert.equal(logged.includes('npm run db:migrate'), true)
    assert.equal(logged.includes('npm start'), true)
    assert.equal(logged.some((line) => /stop postgres$/.test(line)), true)
    assert.equal(logged.some((line) => /stop .*influxdb/.test(line)), false)
    assert.match(flat(result), /mode degrade.*echec de demarrage InfluxDB/)
    assert.equal(flat(result).includes('INFLUX-PRIVATE-REFERENCE'), false)
  } finally {
    await area.dispose()
  }
})

test('un conteneur Influx non actif après lancement conserve Centrale démarrable en mode dégradé', { skip }, async () => {
  const area = await sandbox({ influx: true, influxState: 'exited' })
  try {
    const result = run(area)
    assert.equal(result.status, 0, flat(result))
    const logged = await calls(area)
    assert.equal(logged.some((line) => /ps --format \{\{\.State\}\} influxdb$/.test(line)), true)
    assert.equal(logged.includes('npm run db:migrate'), true)
    assert.equal(logged.includes('npm start'), true)
    assert.match(flat(result), /mode degrade.*conteneur InfluxDB non actif/)
  } finally {
    await area.dispose()
  }
})

test('un conteneur Influx actif est annoncé sans prétendre vérifier son API', { skip }, async () => {
  const area = await sandbox({ influx: true, influxState: 'running' })
  try {
    const result = run(area)
    assert.equal(result.status, 0, flat(result))
    assert.match(flat(result), /InfluxDB actif; disponibilite API non verifiee/)
    assert.equal(flat(result).includes('INFLUX-PRIVATE-REFERENCE'), false)
  } finally {
    await area.dispose()
  }
})
