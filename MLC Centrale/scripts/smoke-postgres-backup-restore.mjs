import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupArtifactExporter } from '../src/backup-artifact-exporter.mjs'
import { createBackupArtifactRestorer } from '../src/backup-artifact-restorer.mjs'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'
import { loadMigrations } from '../src/migration-runner.mjs'
import { createPostgresBackup } from '../src/postgres-backup.mjs'
import { createPostgresBackupRestorer } from '../src/postgres-backup-restorer.mjs'

const temporaryRoot = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-backup-restore-smoke-'))
const sourceDatabase = `mlc_backup_restore_source_${randomUUID().replaceAll('-', '')}`
const targetDatabase = `mlc_backup_restore_stage_${randomUUID().replaceAll('-', '')}`
let sourceCreated = false
let targetCreated = false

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

function dockerPostgres(containerId, args, options) {
  const [tool, ...toolArgs] = args
  return run('docker', ['exec', '-i', '--user', 'postgres', containerId, tool, '--username', 'mlc_central_login', ...toolArgs], options)
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

async function count(containerId, databaseName, query) {
  const output = await dockerPostgres(containerId, ['psql', '--no-align', '--tuples-only', '--dbname', databaseName, '--command', query])
  return Number(output.toString('utf8').trim())
}

const containerId = await resolveContainerId()

try {
  await dockerPostgres(containerId, ['createdb', sourceDatabase])
  sourceCreated = true
  const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
  let schemaSql = 'CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());\n'
  for (const migration of migrations) schemaSql += `${migration.sql}\nINSERT INTO schema_migrations (name) VALUES (${quoteLiteral(migration.name)});\n`
  await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', sourceDatabase], { input: schemaSql })

  const artifactContent = Buffer.from('artefact de restauration staging', 'utf8')
  const artifactHash = createHash('sha256').update(artifactContent).digest('hex')
  const deviceId = randomUUID()
  const artifactId = randomUUID()
  const sourceArtifactRoot = path.join(temporaryRoot, 'source-artifacts')
  await mkdir(sourceArtifactRoot, { recursive: true, mode: 0o700 })
  await writeFile(path.join(sourceArtifactRoot, artifactHash), artifactContent, { mode: 0o600 })
  const seedSql = `
    INSERT INTO devices (id, device_public_id, display_name, enrollment_state, reported_versions, created_at, updated_at)
    VALUES (${quoteLiteral(deviceId)}, 'restore-smoke-device', 'Restore smoke device', 'enrolled', '{}'::jsonb, now(), now());
    INSERT INTO artifacts (id, kind, version, sha256, byte_size, source_uri_or_provenance, validation_state, storage_key, created_at)
    VALUES (${quoteLiteral(artifactId)}, 'companion-runtime', 'restore-smoke', ${quoteLiteral(artifactHash)}, ${artifactContent.byteLength}, 'smoke-local', 'validated', ${quoteLiteral(artifactHash)}, now());
    INSERT INTO operations (id, device_id, adapter_kind, action, artifact_id, idempotency_key, requested_by, requested_at)
    VALUES (${quoteLiteral(randomUUID())}, ${quoteLiteral(deviceId)}, 'companion-runtime', 'install-release', ${quoteLiteral(artifactId)}, 'restore-smoke-operation', 'smoke', now());
    INSERT INTO device_certificates (id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after, created_at)
    VALUES (${quoteLiteral(randomUUID())}, ${quoteLiteral(deviceId)}, 'aa11bb22cc33dd44', ${quoteLiteral(randomBytes(32).toString('hex'))}, ${quoteLiteral(`URI:urn:mlc:device:${deviceId}`)}, now() - interval '1 minute', now() + interval '90 days', now());
    INSERT INTO device_enrollment_invitations (id, device_id, token_hash, expires_at, consumed_at, created_by)
    VALUES (${quoteLiteral(randomUUID())}, ${quoteLiteral(deviceId)}, ${quoteLiteral(randomBytes(32).toString('hex'))}, now() + interval '15 minutes', now(), 'smoke');
    INSERT INTO audit_log (id, actor_type, actor_id, action, object_type, object_id, result, metadata_redacted, created_at)
    VALUES (${quoteLiteral(randomUUID())}, 'system', 'smoke', 'backup.restore.seeded', 'device', ${quoteLiteral(deviceId)}, 'success', '{}'::jsonb, now());
  `
  await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', sourceDatabase], { input: seedSql })

  const keyFile = path.join(temporaryRoot, 'backup.key')
  const exportRoot = path.join(temporaryRoot, 'export-staging')
  const backupDirectory = path.join(temporaryRoot, 'encrypted-backup')
  const restoreArtifactRoot = path.join(temporaryRoot, 'restore-artifacts')
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
  const crypto = createBackupCrypto({ keyFile })
  const postgresBackup = createPostgresBackup({
    dumpDatabase: ({ databaseName }) => dockerPostgres(containerId, ['pg_dump', '--format=custom', '--no-owner', '--no-privileges', '--dbname', databaseName]),
  })
  const dump = await postgresBackup.create({ databaseName: sourceDatabase })
  const artifacts = [{ artifactId, storageKey: artifactHash, sha256: artifactHash, byteSize: artifactContent.byteLength }]
  const exporter = createBackupArtifactExporter({ sourceRoot: sourceArtifactRoot })
  await exporter.exportToStaging({ stagingRoot: exportRoot, artifacts })
  await mkdir(path.join(backupDirectory, 'artifacts'), { recursive: true, mode: 0o700 })
  const plaintextArtifact = await readFile(path.join(exportRoot, 'artifacts', artifactHash))
  await writeFile(path.join(backupDirectory, 'artifacts', `${artifactHash}.aesgcm`), crypto.encrypt(plaintextArtifact), { mode: 0o600 })
  await rm(exportRoot, { recursive: true, force: true })
  const manifest = createBackupManifest({
    backupId: randomUUID(),
    createdAt: new Date().toISOString(),
    migrationNames: migrations.map(({ name }) => name),
    dump: { sha256: dump.sha256, byteSize: dump.byteSize },
    artifacts,
  })
  await writeFile(path.join(backupDirectory, 'postgres.dump.aesgcm'), crypto.encrypt(dump.dump), { mode: 0o600 })
  await writeFile(path.join(backupDirectory, 'manifest.json.aesgcm'), crypto.encrypt(Buffer.from(JSON.stringify(manifest), 'utf8')), { mode: 0o600 })

  const alteredRoot = path.join(temporaryRoot, 'altered-backup')
  await mkdir(path.join(alteredRoot, 'artifacts'), { recursive: true, mode: 0o700 })
  const alteredEnvelope = Buffer.from(await readFile(path.join(backupDirectory, 'artifacts', `${artifactHash}.aesgcm`)))
  alteredEnvelope[alteredEnvelope.length - 1] ^= 0xff
  await writeFile(path.join(alteredRoot, 'artifacts', `${artifactHash}.aesgcm`), alteredEnvelope)
  const restorer = createBackupArtifactRestorer({ crypto })
  const failedStage = path.join(temporaryRoot, 'failed-artifact-stage')
  await assert.rejects(() => restorer.restoreToStaging({ backupDirectory: alteredRoot, stagingRoot: failedStage, artifacts }), /authentification/i)
  await assert.rejects(stat(failedStage), { code: 'ENOENT' })

  const decryptedManifest = JSON.parse(crypto.decrypt(await readFile(path.join(backupDirectory, 'manifest.json.aesgcm'))).toString('utf8'))
  assert.deepEqual(createBackupManifest(decryptedManifest), manifest)
  const restoredDump = crypto.decrypt(await readFile(path.join(backupDirectory, 'postgres.dump.aesgcm')))
  await dockerPostgres(containerId, ['createdb', targetDatabase])
  targetCreated = true
  const postgresRestorer = createPostgresBackupRestorer({
    restoreDatabase: ({ databaseName, dump: restoreDump }) => dockerPostgres(containerId, ['pg_restore', '--no-owner', '--no-privileges', '--dbname', databaseName], { input: restoreDump }),
  })
  await postgresRestorer.restore({ databaseName: targetDatabase, dump: restoredDump })
  const restoredArtifacts = await restorer.restoreToStaging({ backupDirectory, stagingRoot: restoreArtifactRoot, artifacts: decryptedManifest.artifacts })
  assert.deepEqual(restoredArtifacts, artifacts)
  assert.deepEqual(await readFile(path.join(restoreArtifactRoot, artifactHash)), artifactContent)

  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM schema_migrations'), migrations.length)
  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM devices'), 1)
  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM device_certificates'), 1)
  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM device_enrollment_invitations'), 1)
  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM audit_log'), 1)
  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM operations'), 1)
  assert.equal(await count(containerId, targetDatabase, 'SELECT count(*) FROM operations AS o JOIN artifacts AS a ON a.id = o.artifact_id WHERE a.sha256 = ' + quoteLiteral(artifactHash)), 1)

  console.log('POSTGRES_BACKUP_RESTORE_SMOKE=OK staging_database=true staging_artifacts=true fk=true cleanup_failure=true')
} finally {
  if (targetCreated) await dockerPostgres(containerId, ['dropdb', '--if-exists', targetDatabase])
  if (sourceCreated) await dockerPostgres(containerId, ['dropdb', '--if-exists', sourceDatabase])
  const remaining = await dockerPostgres(containerId, ['psql', '--no-align', '--tuples-only', '--dbname', 'postgres', '--command', "SELECT count(*) FROM pg_database WHERE datname LIKE 'mlc_backup_restore_%'"])
  assert.equal(remaining.toString('utf8').trim(), '0')
  await rm(temporaryRoot, { recursive: true, force: true })
  await assert.rejects(stat(temporaryRoot), { code: 'ENOENT' })
}
