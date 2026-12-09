import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupArtifactExporter } from '../src/backup-artifact-exporter.mjs'
import { REFERENCED_ARTIFACTS_QUERY } from '../src/backup-artifact-inventory.mjs'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'
import { loadMigrations } from '../src/migration-runner.mjs'
import { createPostgresBackup } from '../src/postgres-backup.mjs'

const temporaryRoot = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-postgres-artifact-backup-smoke-'))
const databaseName = `mlc_backup_artifact_smoke_${randomUUID().replaceAll('-', '')}`
let databaseCreated = false

function run(command, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) return resolve(Buffer.concat(stdout))
      const detail = Buffer.concat(stderr).toString('utf8').trim().replaceAll(/\r?\n/g, ' ')
      reject(new Error(`Commande locale de smoke échouée (${command}, code ${code})${detail ? ` : ${detail}` : ''}.`))
    })
    child.stdin.end(input)
  })
}

async function resolveContainerId() {
  const output = await run('docker', ['ps', '--filter', 'ancestor=postgres:18.7-bookworm', '--format', '{{.ID}}'])
  const containerId = output.toString('utf8').trim().split(/\s+/)[0]
  if (!/^[a-f0-9]{12,64}$/i.test(containerId ?? '')) throw new Error('Conteneur PostgreSQL local de smoke introuvable.')
  return containerId
}

async function dockerPostgres(containerId, args, options) {
  const [tool, ...toolArgs] = args
  try {
    return await run('docker', ['exec', '-i', '--user', 'postgres', containerId, tool, '--username', 'mlc_central_login', ...toolArgs], options)
  } catch (error) {
    throw new Error(`Commande PostgreSQL de smoke échouée : ${tool}. ${error.message}`)
  }
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function parseArtifactInventory(output) {
  return output.toString('utf8').split(/\r?\n/).filter((line) => line.includes('\t')).map((line) => {
    const [id, storageKey, sha256, byteSize] = line.split('\t')
    if (!id || !storageKey || !sha256 || !byteSize) throw new Error('Inventaire PostgreSQL de smoke invalide.')
    return Object.freeze({ artifactId: id, storageKey, sha256, byteSize: Number(byteSize) })
  })
}

function startSnapshotExporter(containerId) {
  const child = spawn('docker', [
    'exec', '-i', '--user', 'postgres', containerId,
    'psql', '--username', 'mlc_central_login', '--no-align', '--tuples-only', '--quiet', '--dbname', databaseName,
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  let snapshot = ''
  let resolveSnapshot
  let rejectSnapshot
  const ready = new Promise((resolve, reject) => {
    resolveSnapshot = resolve
    rejectSnapshot = reject
  })
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += chunk.toString('utf8')
    const firstLine = output.split(/\r?\n/)[0]?.trim()
    if (!snapshot && /^[0-9a-f-]{5,128}$/i.test(firstLine ?? '')) {
      snapshot = firstLine
      resolveSnapshot(snapshot)
    }
  })
  child.once('error', (error) => { if (!snapshot) rejectSnapshot(error) })
  child.once('close', (code) => {
    if (!snapshot) rejectSnapshot(new Error(`Export de snapshot PostgreSQL échoué (code ${code}).`))
  })
  child.stdin.write('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n')
  return Object.freeze({
    ready,
    close() { child.stdin.end() },
  })
}

const containerId = await resolveContainerId()

try {
  await dockerPostgres(containerId, ['createdb', databaseName])
  databaseCreated = true
  const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
  let schemaSql = 'CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());\n'
  for (const migration of migrations) schemaSql += `${migration.sql}\nINSERT INTO schema_migrations (name) VALUES (${quoteLiteral(migration.name)});\n`
  await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', databaseName], { input: schemaSql })

  const artifactContent = Buffer.from('artifact smoke data', 'utf8')
  const artifactHash = createHash('sha256').update(artifactContent).digest('hex')
  const artifactId = randomUUID()
  const deviceId = randomUUID()
  const artifactSourceRoot = path.join(temporaryRoot, 'active-artifacts')
  await mkdir(artifactSourceRoot, { recursive: true, mode: 0o700 })
  await writeFile(path.join(artifactSourceRoot, artifactHash), artifactContent, { mode: 0o600 })
  const seedSql = `
    INSERT INTO devices (id, device_public_id, display_name, enrollment_state, reported_versions, created_at, updated_at)
    VALUES (${quoteLiteral(deviceId)}, 'backup-artifact-smoke-device', 'Backup artifact smoke device', 'enrolled', '{}'::jsonb, now(), now());
    INSERT INTO artifacts (id, kind, version, sha256, byte_size, source_uri_or_provenance, validation_state, storage_key, created_at)
    VALUES (${quoteLiteral(artifactId)}, 'companion-runtime', 'backup-artifact-smoke', ${quoteLiteral(artifactHash)}, ${artifactContent.byteLength}, 'smoke-local', 'validated', ${quoteLiteral(artifactHash)}, now());
    INSERT INTO operations (id, device_id, adapter_kind, action, artifact_id, idempotency_key, requested_by, requested_at)
    VALUES (${quoteLiteral(randomUUID())}, ${quoteLiteral(deviceId)}, 'companion-runtime', 'install-release', ${quoteLiteral(artifactId)}, 'backup-artifact-smoke-operation', 'smoke', now());
  `
  await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', databaseName], { input: seedSql })

  const keyFile = path.join(temporaryRoot, 'backup.key')
  const backupRoot = path.join(temporaryRoot, 'backup-root')
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
  await mkdir(backupRoot, { recursive: true, mode: 0o700 })
  const snapshotExporter = startSnapshotExporter(containerId)
  try {
    const snapshot = await snapshotExporter.ready
    const postgresBackup = createPostgresBackup({
      dumpDatabase: ({ databaseName: name }) => dockerPostgres(containerId, [
        'pg_dump', '--format=custom', '--no-owner', '--no-privileges', `--snapshot=${snapshot}`, '--dbname', name,
      ]),
    })
    const dump = await postgresBackup.create({ databaseName })
    const inventorySql = `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY; SET TRANSACTION SNAPSHOT ${quoteLiteral(snapshot)}; ${REFERENCED_ARTIFACTS_QUERY}; COMMIT;`
    const artifacts = parseArtifactInventory(await dockerPostgres(containerId, [
      'psql', '--no-align', '--tuples-only', '--field-separator', '\t', '--dbname', databaseName, '--command', inventorySql,
    ]))
    assert.deepEqual(artifacts, [{ artifactId, storageKey: artifactHash, sha256: artifactHash, byteSize: artifactContent.byteLength }])

    const backupId = randomUUID()
    const backupDirectory = path.join(backupRoot, backupId)
    const exporter = createBackupArtifactExporter({ sourceRoot: artifactSourceRoot })
    const exportedArtifacts = await exporter.exportToStaging({ stagingRoot: backupDirectory, artifacts })
    const crypto = createBackupCrypto({ keyFile })
    const manifest = createBackupManifest({
      backupId,
      createdAt: new Date().toISOString(),
      migrationNames: migrations.map(({ name }) => name),
      dump: { sha256: dump.sha256, byteSize: dump.byteSize },
      artifacts: exportedArtifacts,
    })
    await writeFile(path.join(backupDirectory, 'postgres.dump.aesgcm'), crypto.encrypt(dump.dump), { mode: 0o600 })
    await writeFile(path.join(backupDirectory, 'manifest.json.aesgcm'), crypto.encrypt(Buffer.from(JSON.stringify(manifest), 'utf8')), { mode: 0o600 })

    assert.deepEqual(await readFile(path.join(backupDirectory, 'artifacts', artifactHash)), artifactContent)
    assert.deepEqual(crypto.decrypt(await readFile(path.join(backupDirectory, 'postgres.dump.aesgcm'))), dump.dump)
    assert.deepEqual(JSON.parse(crypto.decrypt(await readFile(path.join(backupDirectory, 'manifest.json.aesgcm'))).toString('utf8')), manifest)
  } finally {
    snapshotExporter.close()
  }

  console.log('POSTGRES_ARTIFACT_BACKUP_SMOKE=OK encrypted_dump=true artifacts=true manifest=true snapshot=true')
} finally {
  if (databaseCreated) {
    await dockerPostgres(containerId, ['dropdb', '--if-exists', databaseName])
    const databases = await dockerPostgres(containerId, ['psql', '--no-align', '--tuples-only', '--dbname', 'postgres', '--command', `SELECT 1 FROM pg_database WHERE datname = ${quoteLiteral(databaseName)}`])
    assert.equal(databases.toString('utf8').trim(), '')
  }
  await rm(temporaryRoot, { recursive: true, force: true })
  await assert.rejects(stat(temporaryRoot), { code: 'ENOENT' })
}
