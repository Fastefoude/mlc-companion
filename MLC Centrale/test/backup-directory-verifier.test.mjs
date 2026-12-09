import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'
import { createBackupCaMetadata } from '../src/backup-ca-metadata.mjs'
import { createBackupDirectoryVerifier } from '../src/backup-directory-verifier.mjs'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

async function createFixture({ legacy = false, receipt = 'valid', alterDump = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-verify-'))
  const backupId = randomUUID()
  const backupDirectory = path.join(root, backupId)
  const keyFile = path.join(root, 'backup.key')
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
  const crypto = createBackupCrypto({ keyFile })
  const dump = Buffer.from('dump-fixture', 'utf8')
  const artifact = Buffer.from('artifact-fixture', 'utf8')
  const artifactHash = sha256(artifact)
  const manifest = legacy
    ? {
      formatVersion: 1,
      backupId,
      migrationNames: ['001_initial_schema.sql'],
      dump: { sha256: sha256(dump), byteSize: dump.byteLength },
      artifacts: [{ artifactId: randomUUID(), storageKey: artifactHash, sha256: artifactHash, byteSize: artifact.byteLength }],
    }
    : createBackupManifest({
      backupId,
      createdAt: '2026-11-28T12:34:56.789Z',
      migrationNames: ['001_initial_schema.sql'],
      dump: { sha256: sha256(dump), byteSize: dump.byteLength },
      artifacts: [{ artifactId: randomUUID(), storageKey: artifactHash, sha256: artifactHash, byteSize: artifact.byteLength }],
    })
  const manifestBuffer = Buffer.from(JSON.stringify(manifest), 'utf8')
  await mkdir(path.join(backupDirectory, 'artifacts'), { recursive: true, mode: 0o700 })
  const dumpEnvelope = crypto.encrypt(dump)
  if (alterDump) dumpEnvelope[dumpEnvelope.length - 1] ^= 0xff
  await writeFile(path.join(backupDirectory, 'manifest.json.aesgcm'), crypto.encrypt(manifestBuffer), { mode: 0o600 })
  await writeFile(path.join(backupDirectory, 'postgres.dump.aesgcm'), dumpEnvelope, { mode: 0o600 })
  await writeFile(path.join(backupDirectory, 'artifacts', `${artifactHash}.aesgcm`), crypto.encrypt(artifact), { mode: 0o600 })
  if (receipt !== 'none') {
    const proof = {
      formatVersion: 1,
      backupId,
      verifiedAt: '2026-11-28T13:00:00.000Z',
      verificationLevel: 'staging-restore',
      manifestSha256: receipt === 'valid' ? sha256(manifestBuffer) : sha256('another-manifest'),
    }
    await writeFile(path.join(backupDirectory, 'verification.json.aesgcm'), crypto.encrypt(Buffer.from(JSON.stringify(proof), 'utf8')), { mode: 0o600 })
  }
  return { root, backupId, backupDirectory, crypto }
}

test('dérive complete et verified d’une archive v2 authentifiée et liée à son reçu staging', async () => {
  const fixture = await createFixture()
  try {
    const verifier = createBackupDirectoryVerifier({ crypto: fixture.crypto })
    assert.deepEqual(await verifier.inspect({ backupDirectory: fixture.backupDirectory }), {
      backupId: fixture.backupId,
      createdAt: '2026-11-28T12:34:56.789Z',
      complete: true,
      verified: true,
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('conserve les archives v1 et les archives altérées comme non supprimables', async () => {
  const legacy = await createFixture({ legacy: true, receipt: 'none' })
  const altered = await createFixture({ alterDump: true })
  try {
    const legacyState = await createBackupDirectoryVerifier({ crypto: legacy.crypto }).inspect({ backupDirectory: legacy.backupDirectory })
    const alteredState = await createBackupDirectoryVerifier({ crypto: altered.crypto }).inspect({ backupDirectory: altered.backupDirectory })

    assert.deepEqual(legacyState, { backupId: legacy.backupId, createdAt: null, complete: true, verified: false })
    assert.deepEqual(alteredState, { backupId: altered.backupId, createdAt: null, complete: false, verified: false })
  } finally {
    await rm(legacy.root, { recursive: true, force: true })
    await rm(altered.root, { recursive: true, force: true })
  }
})

test('refuse le statut verified lorsque le reçu ne lie pas le manifeste inspecté', async () => {
  const fixture = await createFixture({ receipt: 'invalid' })
  try {
    const result = await createBackupDirectoryVerifier({ crypto: fixture.crypto }).inspect({ backupDirectory: fixture.backupDirectory })
    assert.deepEqual(result, {
      backupId: fixture.backupId,
      createdAt: '2026-11-28T12:34:56.789Z',
      complete: true,
      verified: false,
    })
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})
