import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupDirectoryVerifier } from '../src/backup-directory-verifier.mjs'
import { createBackupManifest } from '../src/backup-manifest.mjs'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

test('refuse une archive v3 sans ses deux enveloppes CA chiffrées et intègres', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-directory-'))
  try {
    const backupId = randomUUID()
    const backupDirectory = path.join(root, backupId)
    const keyFile = path.join(root, 'backup.key')
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
    const crypto = createBackupCrypto({ keyFile })
    const enrollmentCa = {
      certificate: { sha256: 'a'.repeat(64), byteSize: 1, publicKeySha256: 'b'.repeat(64) },
      privateKey: { sha256: 'c'.repeat(64), byteSize: 1, publicKeySha256: 'b'.repeat(64) },
    }
    const dump = Buffer.from('dump-fixture')
    const artifact = Buffer.from('artifact-fixture')
    const artifactHash = sha256(artifact)
    const manifest = createBackupManifest({ backupId, createdAt: '2026-11-28T12:34:56.789Z', migrationNames: ['001_initial_schema.sql'], dump: { sha256: sha256(dump), byteSize: dump.byteLength }, artifacts: [{ artifactId: randomUUID(), storageKey: artifactHash, sha256: artifactHash, byteSize: artifact.byteLength }], enrollmentCa })
    const plaintext = Buffer.from(JSON.stringify(manifest))
    await mkdir(path.join(backupDirectory, 'artifacts'), { recursive: true, mode: 0o700 })
    await writeFile(path.join(backupDirectory, 'manifest.json.aesgcm'), crypto.encrypt(plaintext), { mode: 0o600 })
    await writeFile(path.join(backupDirectory, 'postgres.dump.aesgcm'), crypto.encrypt(dump), { mode: 0o600 })
    await writeFile(path.join(backupDirectory, 'artifacts', `${artifactHash}.aesgcm`), crypto.encrypt(artifact), { mode: 0o600 })
    await writeFile(path.join(backupDirectory, 'verification.json.aesgcm'), crypto.encrypt(Buffer.from(JSON.stringify({ formatVersion: 1, backupId, verifiedAt: '2026-11-28T13:00:00.000Z', verificationLevel: 'staging-restore', manifestSha256: sha256(plaintext) }))), { mode: 0o600 })
    assert.deepEqual(await createBackupDirectoryVerifier({ crypto }).inspect({ backupDirectory }), { backupId, createdAt: null, complete: false, verified: false })
  } finally { await rm(root, { recursive: true, force: true }) }
})
