import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createBackupCaExporter } from '../src/backup-ca-exporter.mjs'
import { createBackupCaMetadata } from '../src/backup-ca-metadata.mjs'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

test('annule la publication CA lorsque le chiffrement de la seconde enveloppe échoue', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-export-rollback-'))
  try {
    const stagingRoot = path.join(root, 'staging')
    const certificateFile = path.join(root, 'certificate.pem')
    const privateKeyFile = path.join(root, 'private-key.pem')
    const keyFile = path.join(root, 'backup.key')
    const source = await createEnrollmentCryptoSpike({ deviceId: randomUUID() })
    const privateKey = '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n'
    await mkdir(stagingRoot)
    await Promise.all([writeFile(keyFile, randomBytes(32)), writeFile(certificateFile, source.caCertificatePem), writeFile(privateKeyFile, privateKey)])
    const enrollmentCa = {
      certificate: { sha256: sha256(source.caCertificatePem), byteSize: Buffer.byteLength(source.caCertificatePem), publicKeySha256: 'a'.repeat(64) },
      privateKey: { sha256: sha256(privateKey), byteSize: Buffer.byteLength(privateKey), publicKeySha256: 'b'.repeat(64) },
    }
    const actualCrypto = createBackupCrypto({ keyFile })
    let calls = 0
    const crypto = { encrypt(value) { calls += 1; if (calls === 2) throw new Error('injected'); return actualCrypto.encrypt(value) } }
    await assert.rejects(createBackupCaExporter({ crypto, createId: () => 'rollback' }).exportToStaging({ stagingRoot, certificateFile, privateKeyFile, enrollmentCa }), /Export CA externe refusé/)
    assert.deepEqual(await readdir(stagingRoot), [])
  } finally { await rm(root, { recursive: true, force: true }) }
})
