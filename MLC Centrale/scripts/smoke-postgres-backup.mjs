import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'
import { loadMigrations } from '../src/migration-runner.mjs'
import { createPostgresBackup } from '../src/postgres-backup.mjs'

const temporaryRoot = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-postgres-backup-smoke-'))
const databaseName = `mlc_backup_smoke_${randomUUID().replaceAll('-', '')}`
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
      reject(new Error(`Commande locale de smoke échouée (${command}, code ${code}).`))
    })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

async function resolveContainerId() {
  const supplied = process.env.MLC_SMOKE_POSTGRES_CONTAINER
  if (typeof supplied === 'string' && /^[a-f0-9]{12,64}$/i.test(supplied)) return supplied
  const output = await run('docker', ['ps', '--filter', 'ancestor=postgres:18.7-bookworm', '--format', '{{.ID}}'])
  const containerId = output.toString('utf8').trim().split(/\s+/)[0]
  if (!/^[a-f0-9]{12,64}$/i.test(containerId ?? '')) {
    throw new Error('Conteneur PostgreSQL local de smoke introuvable.')
  }
  return containerId
}

function dockerPostgres(containerId, args, options) {
  const [tool, ...toolArgs] = args
  return run('docker', ['exec', '-i', '--user', 'postgres', containerId, tool, '--username', 'mlc_central_login', ...toolArgs], options)
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

const containerId = await resolveContainerId()

try {
  await dockerPostgres(containerId, ['createdb', databaseName])
  databaseCreated = true

  const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
  let schemaSql = 'CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());\n'
  for (const migration of migrations) {
    schemaSql += `${migration.sql}\nINSERT INTO schema_migrations (name) VALUES (${quoteLiteral(migration.name)});\n`
  }
  await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', databaseName], { input: schemaSql })

  const deviceId = randomUUID()
  const artifactId = randomUUID()
  const operationId = randomUUID()
  const certificateId = randomUUID()
  const invitationId = randomUUID()
  const artifactHash = randomBytes(32).toString('hex')
  const publicKeyHash = randomBytes(32).toString('hex')
  const invitationHash = randomBytes(32).toString('hex')
  const seedSql = `
    INSERT INTO devices (id, device_public_id, display_name, enrollment_state, reported_versions, created_at, updated_at)
    VALUES (${quoteLiteral(deviceId)}, 'backup-smoke-device', 'Backup smoke device', 'enrolled', '{}'::jsonb, now(), now());
    INSERT INTO artifacts (id, kind, version, sha256, byte_size, source_uri_or_provenance, validation_state, storage_key, created_at)
    VALUES (${quoteLiteral(artifactId)}, 'companion-runtime', 'backup-smoke', ${quoteLiteral(artifactHash)}, 17, 'smoke-local', 'validated', ${quoteLiteral(artifactHash)}, now());
    INSERT INTO operations (id, device_id, adapter_kind, action, artifact_id, idempotency_key, requested_by, requested_at)
    VALUES (${quoteLiteral(operationId)}, ${quoteLiteral(deviceId)}, 'companion-runtime', 'install-release', ${quoteLiteral(artifactId)}, 'backup-smoke-operation', 'smoke', now());
    INSERT INTO device_certificates (id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after, created_at)
    VALUES (${quoteLiteral(certificateId)}, ${quoteLiteral(deviceId)}, 'aabbccddeeff0011', ${quoteLiteral(publicKeyHash)}, ${quoteLiteral(`URI:urn:mlc:device:${deviceId}`)}, now() - interval '1 minute', now() + interval '90 days', now());
    INSERT INTO device_enrollment_invitations (id, device_id, token_hash, expires_at, consumed_at, created_by)
    VALUES (${quoteLiteral(invitationId)}, ${quoteLiteral(deviceId)}, ${quoteLiteral(invitationHash)}, now() + interval '15 minutes', now(), 'smoke');
    INSERT INTO audit_log (id, actor_type, actor_id, action, object_type, object_id, result, metadata_redacted, created_at)
    VALUES (${quoteLiteral(randomUUID())}, 'system', 'smoke', 'backup.seeded', 'device', ${quoteLiteral(deviceId)}, 'success', '{}'::jsonb, now());
  `
  await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', databaseName], { input: seedSql })

  const keyFile = path.join(temporaryRoot, 'backup.key')
  const backupRoot = path.join(temporaryRoot, 'backup-root')
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
  const crypto = createBackupCrypto({ keyFile })
  const postgresBackup = createPostgresBackup({
    dumpDatabase: async ({ databaseName: name }) => dockerPostgres(containerId, [
      'pg_dump', '--format=custom', '--no-owner', '--no-privileges', '--dbname', name,
    ]),
  })
  const dump = await postgresBackup.create({ databaseName })
  const backupId = randomUUID()
  const manifest = createBackupManifest({
    backupId,
    createdAt: new Date().toISOString(),
    migrationNames: migrations.map(({ name }) => name),
    dump: { sha256: dump.sha256, byteSize: dump.byteSize },
    artifacts: [],
  })
  const backupDirectory = path.join(backupRoot, backupId)
  await (await import('node:fs/promises')).mkdir(backupDirectory, { recursive: true, mode: 0o700 })
  await writeFile(path.join(backupDirectory, 'postgres.dump.aesgcm'), crypto.encrypt(dump.dump), { mode: 0o600 })
  await writeFile(path.join(backupDirectory, 'manifest.json.aesgcm'), crypto.encrypt(Buffer.from(JSON.stringify(manifest), 'utf8')), { mode: 0o600 })

  const restoredDump = crypto.decrypt(await readFile(path.join(backupDirectory, 'postgres.dump.aesgcm')))
  assert.deepEqual(restoredDump, dump.dump)
  assert.deepEqual(
    JSON.parse(crypto.decrypt(await readFile(path.join(backupDirectory, 'manifest.json.aesgcm'))).toString('utf8')),
    manifest,
  )
  const listing = await dockerPostgres(containerId, ['pg_restore', '--list'], { input: restoredDump })
  assert.match(listing.toString('utf8'), /TABLE public devices/)
  assert.match(listing.toString('utf8'), /TABLE public device_certificates/)
  assert.match(listing.toString('utf8'), /TABLE public artifacts/)

  console.log('POSTGRES_BACKUP_SMOKE=OK encrypted_dump=true manifest=true pg_restore_listed=true')
} finally {
  if (databaseCreated) {
    await dockerPostgres(containerId, ['dropdb', '--if-exists', databaseName])
    const databases = await dockerPostgres(containerId, ['psql', '--no-align', '--tuples-only', '--dbname', 'postgres', '--command', `SELECT 1 FROM pg_database WHERE datname = ${quoteLiteral(databaseName)}`])
    assert.equal(databases.toString('utf8').trim(), '')
  }
  await rm(temporaryRoot, { recursive: true, force: true })
  await assert.rejects(stat(temporaryRoot), { code: 'ENOENT' })
}
