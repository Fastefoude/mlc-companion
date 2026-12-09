import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createBackupManifest, parseBackupManifest } from '../src/backup-manifest.mjs'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

test('crée un manifeste de sauvegarde versionné et expurgé liant dump, migrations et artefacts', () => {
  const backupId = randomUUID()
  const manifest = createBackupManifest({
    backupId,
    createdAt: '2026-11-28T12:34:56.789Z',
    migrationNames: ['001_initial_schema.sql', '005_device_enrollment.sql'],
    dump: { sha256: sha256('dump'), byteSize: 4 },
    artifacts: [
      { artifactId: randomUUID(), storageKey: sha256('artifact'), sha256: sha256('artifact'), byteSize: 8 },
    ],
  })

  assert.deepEqual(manifest, {
    formatVersion: 2,
    backupId,
    createdAt: '2026-11-28T12:34:56.789Z',
    migrationNames: ['001_initial_schema.sql', '005_device_enrollment.sql'],
    dump: { sha256: sha256('dump'), byteSize: 4 },
    artifacts: [{ artifactId: manifest.artifacts[0].artifactId, storageKey: sha256('artifact'), sha256: sha256('artifact'), byteSize: 8 }],
  })
  assert.doesNotMatch(JSON.stringify(manifest), /private|csr|token|password|postgresql:/i)
})

test('lit encore un manifeste v1 mais exige createdAt pour produire un manifeste v2', () => {
  const backupId = randomUUID()
  const legacy = {
    formatVersion: 1,
    backupId,
    migrationNames: ['001_initial_schema.sql'],
    dump: { sha256: sha256('dump'), byteSize: 4 },
    artifacts: [],
  }

  assert.deepEqual(parseBackupManifest(Buffer.from(JSON.stringify(legacy), 'utf8')), legacy)
  assert.throws(
    () => createBackupManifest({
      backupId,
      migrationNames: ['001_initial_schema.sql'],
      dump: { sha256: sha256('dump'), byteSize: 4 },
      artifacts: [],
    }),
    /createdAt/i,
  )
})

test('refuse un manifeste incomplet avant toute écriture de sauvegarde', () => {
  assert.throws(
    () => createBackupManifest({
      backupId: randomUUID(),
      migrationNames: ['migration.sql'],
      dump: { sha256: 'invalid', byteSize: 1 },
      artifacts: [],
    }),
    /migration|sha256/i,
  )
})

test('crée un manifeste v3 expurgé lorsqu’une matière CA externe est déclarée', () => {
  const backupId = randomUUID()
  const manifest = createBackupManifest({
    backupId,
    createdAt: '2026-11-28T12:34:56.789Z',
    migrationNames: ['001_initial_schema.sql'],
    dump: { sha256: sha256('dump'), byteSize: 4 },
    artifacts: [],
    enrollmentCa: {
      certificate: { sha256: sha256('certificate'), byteSize: 11, publicKeySha256: sha256('certificate-public-key') },
      privateKey: { sha256: sha256('private-key'), byteSize: 11, publicKeySha256: sha256('private-key-public') },
    },
  })

  assert.deepEqual(manifest, {
    formatVersion: 3,
    backupId,
    createdAt: '2026-11-28T12:34:56.789Z',
    migrationNames: ['001_initial_schema.sql'],
    dump: { sha256: sha256('dump'), byteSize: 4 },
    artifacts: [],
    enrollmentCa: {
      certificate: { sha256: sha256('certificate'), byteSize: 11, publicKeySha256: sha256('certificate-public-key') },
      privateKey: { sha256: sha256('private-key'), byteSize: 11, publicKeySha256: sha256('private-key-public') },
    },
  })
  assert.deepEqual(parseBackupManifest(Buffer.from(JSON.stringify(manifest), 'utf8')), manifest)
  assert.doesNotMatch(JSON.stringify(manifest), /BEGIN|PRIVATE KEY|CERTIFICATE-----|pem|path/i)
})
