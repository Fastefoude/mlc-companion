import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupCaExporter } from '../src/backup-ca-exporter.mjs'
import { createBackupCaMetadata } from '../src/backup-ca-metadata.mjs'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'

test('publie atomiquement deux enveloppes CA AES-GCM sans PEM en clair', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-ca-export-'))
  try {
    const keyFile = path.join(directory, 'backup.key')
    const sourceRoot = path.join(directory, 'external-ca')
    const stagingRoot = path.join(directory, 'backup-staging')
    const certificateFile = path.join(sourceRoot, 'certificate.pem')
    const privateKeyFile = path.join(sourceRoot, 'private-key.pem')
    const material = await createEnrollmentCryptoSpike({ deviceId: randomUUID() })
    const privateKeyPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
    await mkdir(sourceRoot)
    await mkdir(stagingRoot)
    await Promise.all([
      writeFile(keyFile, randomBytes(32), { mode: 0o600 }),
      writeFile(certificateFile, material.caCertificatePem, { mode: 0o600 }),
      writeFile(privateKeyFile, privateKeyPem, { mode: 0o600 }),
    ])

    const crypto = createBackupCrypto({ keyFile })
    const enrollmentCa = await createBackupCaMetadata().inspect({ certificateFile, privateKeyFile })
    const exported = await createBackupCaExporter({ crypto }).exportToStaging({
      stagingRoot,
      certificateFile,
      privateKeyFile,
      enrollmentCa,
    })

    assert.deepEqual(exported, enrollmentCa)
    assert.deepEqual(
      crypto.decrypt(await readFile(path.join(stagingRoot, 'enrollment-ca', 'certificate.pem.aesgcm'))),
      Buffer.from(material.caCertificatePem, 'utf8'),
    )
    assert.deepEqual(
      crypto.decrypt(await readFile(path.join(stagingRoot, 'enrollment-ca', 'private-key.pem.aesgcm'))),
      Buffer.from(privateKeyPem, 'utf8'),
    )
    assert.deepEqual(await readdir(stagingRoot), ['enrollment-ca'])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
