import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupDirectoryVerifier } from '../src/backup-directory-verifier.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'
import { loadMigrations } from '../src/migration-runner.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const commandScript = path.join(projectRoot, 'scripts', 'verify-backup-staging.mjs')

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function run(command, args, { input, environment, binaryOutput = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: environment,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => resolve({
      code,
      stdout: binaryOutput ? Buffer.concat(stdout) : Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }))
    child.stdin.end(input)
  })
}

async function dockerPostgres(containerId, args, options) {
  const [tool, ...toolArgs] = args
  const result = await run('docker', ['exec', '-i', '--user', 'postgres', containerId, tool, '--username', 'mlc_central_login', ...toolArgs], options)
  if (result.code !== 0) throw new Error(`Commande Docker locale échouée (${tool}, code ${result.code}).`)
  return Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout, 'utf8')
}

async function resolveContainerId() {
  const result = await run('docker', ['ps', '--filter', 'ancestor=postgres:18.7-bookworm', '--format', '{{.ID}}'])
  const containerId = result.stdout.trim().split(/\s+/)[0]
  if (result.code !== 0 || !/^[a-f0-9]{12,64}$/i.test(containerId ?? '')) throw new Error('Conteneur PostgreSQL local de test introuvable.')
  return containerId
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

async function createArchiveFixture({ enrollmentCa } = {}) {
  const root = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-backup-staging-verify-test-'))
  const sourceDatabase = `mlc_backup_verify_source_${randomUUID().replaceAll('-', '')}`
  const backupId = randomUUID()
  const backupRoot = path.join(root, 'backups')
  const backupDirectory = path.join(backupRoot, backupId)
  const activeArtifactRoot = path.join(root, 'active-artifacts')
  const activeCaRoot = path.join(root, 'active-ca')
  const keyFile = path.join(root, 'backup.key')
  const containerId = await resolveContainerId()
  let sourceCreated = false

  try {
    await mkdir(backupRoot, { mode: 0o700 })
    await mkdir(activeArtifactRoot, { mode: 0o700 })
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
    await dockerPostgres(containerId, ['createdb', sourceDatabase])
    sourceCreated = true

    const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
    let schemaSql = 'CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());\n'
    for (const migration of migrations) schemaSql += `${migration.sql}\nINSERT INTO schema_migrations (name) VALUES (${quoteLiteral(migration.name)});\n`
    await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', sourceDatabase], { input: schemaSql })

    const artifactContent = Buffer.from('artefact de vérification staging', 'utf8')
    const artifactHash = sha256(artifactContent)
    const artifactId = randomUUID()
    const deviceId = randomUUID()
    await writeFile(path.join(activeArtifactRoot, artifactHash), artifactContent, { mode: 0o600 })
    const seedSql = `
      INSERT INTO devices (id, device_public_id, display_name, enrollment_state, reported_versions, created_at, updated_at)
      VALUES (${quoteLiteral(deviceId)}, 'verify-stage-device', 'Verify stage device', 'enrolled', '{}'::jsonb, now(), now());
      INSERT INTO artifacts (id, kind, version, sha256, byte_size, source_uri_or_provenance, validation_state, storage_key, created_at)
      VALUES (${quoteLiteral(artifactId)}, 'companion-runtime', 'verify-stage', ${quoteLiteral(artifactHash)}, ${artifactContent.byteLength}, 'test-local', 'validated', ${quoteLiteral(artifactHash)}, now());
      INSERT INTO operations (id, device_id, adapter_kind, action, artifact_id, idempotency_key, requested_by, requested_at)
      VALUES (${quoteLiteral(randomUUID())}, ${quoteLiteral(deviceId)}, 'companion-runtime', 'install-release', ${quoteLiteral(artifactId)}, 'verify-stage-operation', 'test', now());
    `
    await dockerPostgres(containerId, ['psql', '--set', 'ON_ERROR_STOP=1', '--dbname', sourceDatabase], { input: seedSql })

    const dumpResult = await dockerPostgres(containerId, ['pg_dump', '--format=custom', '--no-owner', '--no-privileges', '--dbname', sourceDatabase], { binaryOutput: true })
    const crypto = createBackupCrypto({ keyFile })
    const enrollmentCaMetadata = enrollmentCa === undefined
      ? undefined
      : (() => {
          const certificatePem = Buffer.from(enrollmentCa.certificatePem)
          const privateKeyPem = Buffer.from(enrollmentCa.privateKeyPem)
          const publicKeySha256 = sha256(new X509Certificate(certificatePem).publicKey.export({ type: 'spki', format: 'der' }))
          return {
            certificate: { sha256: sha256(certificatePem), byteSize: certificatePem.byteLength, publicKeySha256 },
            privateKey: { sha256: sha256(privateKeyPem), byteSize: privateKeyPem.byteLength, publicKeySha256 },
          }
        })()
    const manifest = createBackupManifest({
      backupId,
      createdAt: '2026-11-28T17:00:00.000Z',
      migrationNames: migrations.map(({ name }) => name),
      dump: { sha256: sha256(dumpResult), byteSize: dumpResult.byteLength },
      artifacts: [{ artifactId, storageKey: artifactHash, sha256: artifactHash, byteSize: artifactContent.byteLength }],
      enrollmentCa: enrollmentCaMetadata,
    })
    const manifestPlaintext = Buffer.from(JSON.stringify(manifest), 'utf8')
    await mkdir(path.join(backupDirectory, 'artifacts'), { recursive: true, mode: 0o700 })
    await writeFile(path.join(backupDirectory, 'postgres.dump.aesgcm'), crypto.encrypt(dumpResult), { mode: 0o600 })
    await writeFile(path.join(backupDirectory, 'manifest.json.aesgcm'), crypto.encrypt(manifestPlaintext), { mode: 0o600 })
    await writeFile(path.join(backupDirectory, 'artifacts', `${artifactHash}.aesgcm`), crypto.encrypt(artifactContent), { mode: 0o600 })
    if (enrollmentCa !== undefined) {
      await mkdir(path.join(backupDirectory, 'enrollment-ca'), { mode: 0o700 })
      await mkdir(activeCaRoot, { mode: 0o700 })
      await Promise.all([
        writeFile(path.join(backupDirectory, 'enrollment-ca', 'certificate.pem.aesgcm'), crypto.encrypt(Buffer.from(enrollmentCa.certificatePem)), { mode: 0o600 }),
        writeFile(path.join(backupDirectory, 'enrollment-ca', 'private-key.pem.aesgcm'), crypto.encrypt(Buffer.from(enrollmentCa.privateKeyPem)), { mode: 0o600 }),
        writeFile(path.join(activeCaRoot, 'certificate.pem'), enrollmentCa.certificatePem, { mode: 0o600 }),
        writeFile(path.join(activeCaRoot, 'private-key.pem'), enrollmentCa.privateKeyPem, { mode: 0o600 }),
      ])
    }

    return {
      root,
      sourceDatabase,
      backupId,
      backupRoot,
      backupDirectory,
      activeArtifactRoot,
      keyFile,
      crypto,
      manifestPlaintext,
      containerId,
      activeCa: enrollmentCa === undefined
        ? undefined
        : Object.freeze({
            certificateFile: path.join(activeCaRoot, 'certificate.pem'),
            privateKeyFile: path.join(activeCaRoot, 'private-key.pem'),
          }),
    }
  } catch (error) {
    if (sourceCreated) await dockerPostgres(containerId, ['dropdb', '--if-exists', sourceDatabase])
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

async function assertStagingCleaned(fixture) {
  const remaining = await dockerPostgres(fixture.containerId, ['psql', '--no-align', '--tuples-only', '--dbname', 'postgres', '--command', "SELECT count(*) FROM pg_database WHERE datname LIKE 'mlc_backup_restore_stage_%'"])
  assert.equal(remaining.toString('utf8').trim(), '0')
  const entries = await (await import('node:fs/promises')).readdir(fixture.root)
  assert.equal(entries.some((entry) => entry.startsWith('mlc-backup-verify-stage-') || entry.startsWith('mlc-backup-verify-ca-stage-')), false)
}

async function destroyFixture(fixture) {
  await dockerPostgres(fixture.containerId, ['dropdb', '--if-exists', fixture.sourceDatabase])
  await assertStagingCleaned(fixture)
  await rm(fixture.root, { recursive: true, force: true })
  await assert.rejects(stat(fixture.root), { code: 'ENOENT' })
}

test('la commande restaure une archive AES-GCM en staging puis publie un reçu chiffré vérifiable', async () => {
  const fixture = await createArchiveFixture()
  try {
    const manifestBefore = await readFile(path.join(fixture.backupDirectory, 'manifest.json.aesgcm'))
    const dumpBefore = await readFile(path.join(fixture.backupDirectory, 'postgres.dump.aesgcm'))
    const environment = {
      ...process.env,
      MLC_BACKUP_ROOT: fixture.backupRoot,
      MLC_BACKUP_KEY_FILE: fixture.keyFile,
      MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
      TMPDIR: fixture.root,
    }

    const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId], { environment })

    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { backupId: fixture.backupId, verified: true })
    assert.equal(result.stderr, '')
    assert.deepEqual(await readFile(path.join(fixture.backupDirectory, 'manifest.json.aesgcm')), manifestBefore)
    assert.deepEqual(await readFile(path.join(fixture.backupDirectory, 'postgres.dump.aesgcm')), dumpBefore)
    assert.deepEqual(await createBackupDirectoryVerifier({ crypto: fixture.crypto }).inspect({ backupDirectory: fixture.backupDirectory }), {
      backupId: fixture.backupId,
      createdAt: '2026-11-28T17:00:00.000Z',
      complete: true,
      verified: true,
    })
  } finally {
    await destroyFixture(fixture)
  }
})

test('la commande atteste une archive v3 seulement après restauration staging de la CA', async () => {
  const material = await createEnrollmentCryptoSpike({ deviceId: '66666666-6666-4666-8666-666666666666' })
  const fixture = await createArchiveFixture({
    enrollmentCa: {
      certificatePem: material.certificatePem,
      privateKeyPem: material.privateKeyPem,
    },
  })
  try {
    const activeCertificateBefore = await readFile(fixture.activeCa.certificateFile)
    const environment = {
      ...process.env,
      MLC_BACKUP_ROOT: fixture.backupRoot,
      MLC_BACKUP_KEY_FILE: fixture.keyFile,
      MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: fixture.activeCa.certificateFile,
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: fixture.activeCa.privateKeyFile,
      TMPDIR: fixture.root,
    }

    const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId], { environment })

    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { backupId: fixture.backupId, verified: true })
    assert.equal(result.stderr, '')
    assert.equal((await stat(path.join(fixture.backupDirectory, 'verification.json.aesgcm'))).isFile(), true)
    assert.deepEqual(await readFile(fixture.activeCa.certificateFile), activeCertificateBefore)
    assert.deepEqual(await createBackupDirectoryVerifier({ crypto: fixture.crypto }).inspect({ backupDirectory: fixture.backupDirectory }), {
      backupId: fixture.backupId,
      createdAt: '2026-11-28T17:00:00.000Z',
      complete: true,
      verified: true,
    })
  } finally {
    await destroyFixture(fixture)
  }
})

test('la commande refuse une archive v3 dont la CA déchiffrable diverge du manifeste sans publier de reçu', async () => {
  const declaredMaterial = await createEnrollmentCryptoSpike({ deviceId: '77777777-7777-4777-8777-777777777777' })
  const divergentMaterial = await createEnrollmentCryptoSpike({ deviceId: '88888888-8888-4888-8888-888888888888' })
  const fixture = await createArchiveFixture({
    enrollmentCa: {
      certificatePem: declaredMaterial.certificatePem,
      privateKeyPem: declaredMaterial.privateKeyPem,
    },
  })
  try {
    await Promise.all([
      writeFile(path.join(fixture.backupDirectory, 'enrollment-ca', 'certificate.pem.aesgcm'), fixture.crypto.encrypt(Buffer.from(divergentMaterial.certificatePem)), { mode: 0o600 }),
      writeFile(path.join(fixture.backupDirectory, 'enrollment-ca', 'private-key.pem.aesgcm'), fixture.crypto.encrypt(Buffer.from(divergentMaterial.privateKeyPem)), { mode: 0o600 }),
    ])
    const environment = {
      ...process.env,
      MLC_BACKUP_ROOT: fixture.backupRoot,
      MLC_BACKUP_KEY_FILE: fixture.keyFile,
      MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: fixture.activeCa.certificateFile,
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: fixture.activeCa.privateKeyFile,
      TMPDIR: fixture.root,
    }

    const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId], { environment })

    assert.equal(result.code, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /restauration de la CA staging/i)
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /BEGIN (?:CERTIFICATE|PRIVATE KEY)|backup\.key/i)
    await assert.rejects(stat(path.join(fixture.backupDirectory, 'verification.json.aesgcm')), { code: 'ENOENT' })
    await assertStagingCleaned(fixture)
  } finally {
    await destroyFixture(fixture)
  }
})

test('la commande refuse une archive v3 dont une enveloppe CA AES-GCM est altérée sans publier de reçu', async () => {
  const material = await createEnrollmentCryptoSpike({ deviceId: '99999999-9999-4999-8999-999999999999' })
  const fixture = await createArchiveFixture({
    enrollmentCa: {
      certificatePem: material.certificatePem,
      privateKeyPem: material.privateKeyPem,
    },
  })
  try {
    const privateKeyEnvelope = path.join(fixture.backupDirectory, 'enrollment-ca', 'private-key.pem.aesgcm')
    const alteredEnvelope = Buffer.from(await readFile(privateKeyEnvelope))
    alteredEnvelope[alteredEnvelope.byteLength - 1] ^= 0xff
    await writeFile(privateKeyEnvelope, alteredEnvelope, { mode: 0o600 })
    const environment = {
      ...process.env,
      MLC_BACKUP_ROOT: fixture.backupRoot,
      MLC_BACKUP_KEY_FILE: fixture.keyFile,
      MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: fixture.activeCa.certificateFile,
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: fixture.activeCa.privateKeyFile,
      TMPDIR: fixture.root,
    }

    const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId], { environment })

    assert.equal(result.code, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /restauration de la CA staging/i)
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /BEGIN (?:CERTIFICATE|PRIVATE KEY)|backup\.key/i)
    await assert.rejects(stat(path.join(fixture.backupDirectory, 'verification.json.aesgcm')), { code: 'ENOENT' })
    await assertStagingCleaned(fixture)
  } finally {
    await destroyFixture(fixture)
  }
})

test('la commande refuse une archive v3 sans configuration CA active complète ni reçu', async () => {
  const material = await createEnrollmentCryptoSpike({ deviceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
  const { MLC_ENROLLMENT_CA_CERTIFICATE_FILE: ignoredCertificateFile, MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: ignoredPrivateKeyFile, ...baseEnvironment } = process.env
  void ignoredCertificateFile
  void ignoredPrivateKeyFile
  for (const environmentOverride of [
    {},
    { MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'partial-ca-certificate.pem' },
  ]) {
    const fixture = await createArchiveFixture({
      enrollmentCa: {
        certificatePem: material.certificatePem,
        privateKeyPem: material.privateKeyPem,
      },
    })
    try {
      const environment = {
        ...baseEnvironment,
        MLC_BACKUP_ROOT: fixture.backupRoot,
        MLC_BACKUP_KEY_FILE: fixture.keyFile,
        MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
        TMPDIR: fixture.root,
        ...environmentOverride,
      }

      const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId], { environment })

      assert.equal(result.code, 2)
      assert.equal(result.stdout, '')
      assert.match(result.stderr, /Vérification staging refusée/i)
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /BEGIN (?:CERTIFICATE|PRIVATE KEY)|backup\.key/i)
      await assert.rejects(stat(path.join(fixture.backupDirectory, 'verification.json.aesgcm')), { code: 'ENOENT' })
      await assertStagingCleaned(fixture)
    } finally {
      await destroyFixture(fixture)
    }
  }
})

test('la commande refuse une restauration staging en échec sans reçu, sans fuite et sans cible résiduelle', async () => {
  const fixture = await createArchiveFixture()
  try {
    const artifactDirectory = path.join(fixture.backupDirectory, 'artifacts')
    const [artifactEnvelope] = await (await import('node:fs/promises')).readdir(artifactDirectory)
    const corrupted = Buffer.from(await readFile(path.join(artifactDirectory, artifactEnvelope)))
    corrupted[corrupted.length - 1] ^= 0xff
    await writeFile(path.join(artifactDirectory, artifactEnvelope), corrupted, { mode: 0o600 })
    const manifestBefore = await readFile(path.join(fixture.backupDirectory, 'manifest.json.aesgcm'))
    const dumpBefore = await readFile(path.join(fixture.backupDirectory, 'postgres.dump.aesgcm'))
    const sensitiveMarker = 'postgresql://operator:never-print@127.0.0.1:5432/mlc_central'
    const environment = {
      ...process.env,
      MLC_BACKUP_ROOT: fixture.backupRoot,
      MLC_BACKUP_KEY_FILE: fixture.keyFile,
      MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
      MLC_DATABASE_URL: sensitiveMarker,
      TMPDIR: fixture.root,
    }

    const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId], { environment })

    assert.equal(result.code, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /Vérification staging refusée/i)
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /never-print|postgresql:|backup\.key/i)
    await assert.rejects(stat(path.join(fixture.backupDirectory, 'verification.json.aesgcm')), { code: 'ENOENT' })
    assert.deepEqual(await readFile(path.join(fixture.backupDirectory, 'manifest.json.aesgcm')), manifestBefore)
    assert.deepEqual(await readFile(path.join(fixture.backupDirectory, 'postgres.dump.aesgcm')), dumpBefore)
  } finally {
    await destroyFixture(fixture)
  }
})

test('la commande refuse les paramètres de restauration staging hors contrat avant toute publication', async () => {
  const fixture = await createArchiveFixture()
  try {
    const result = await run(process.execPath, [commandScript, '--backup-id', fixture.backupId, '--staging-database', 'mlc_central'], {
      environment: {
        ...process.env,
        MLC_BACKUP_ROOT: fixture.backupRoot,
        MLC_BACKUP_KEY_FILE: fixture.keyFile,
        MLC_ARTIFACT_STORAGE_ROOT: fixture.activeArtifactRoot,
        TMPDIR: fixture.root,
      },
    })

    assert.equal(result.code, 2)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /initialisation/i)
    await assert.rejects(stat(path.join(fixture.backupDirectory, 'verification.json.aesgcm')), { code: 'ENOENT' })
  } finally {
    await destroyFixture(fixture)
  }
})
