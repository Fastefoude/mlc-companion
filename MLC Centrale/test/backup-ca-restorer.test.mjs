import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes, webcrypto, X509Certificate } from 'node:crypto'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createBackupCaRestorer } from '../src/backup-ca-restorer.mjs'

test('refuse une racine de staging CA déjà existante sans la modifier', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-restore-'))
  try {
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const stagingRoot = path.join(temporaryRoot, 'ca-staging')
    await mkdir(stagingRoot)
    const restorer = createBackupCaRestorer({ crypto: { decrypt() { throw new Error('ne doit pas déchiffrer') } } })

    await assert.rejects(
      () => restorer.restoreToStaging({
        backupDirectory,
        stagingRoot,
        enrollmentCa: {
          certificateFile: path.join(temporaryRoot, 'active', 'certificate.pem'),
          privateKeyFile: path.join(temporaryRoot, 'active', 'private-key.pem'),
        },
      }),
      /staging.*absent/i,
    )
    assert.equal((await stat(stagingRoot)).isDirectory(), true)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('refuse une cible staging CA qui désigne le répertoire de la CA active', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-restore-'))
  try {
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const activeCaDirectory = path.join(temporaryRoot, 'active-ca')
    const certificateFile = path.join(activeCaDirectory, 'certificate.pem')
    const privateKeyFile = path.join(activeCaDirectory, 'private-key.pem')
    await mkdir(activeCaDirectory)
    await Promise.all([writeFile(certificateFile, 'certificat actif'), writeFile(privateKeyFile, 'clé active')])
    const restorer = createBackupCaRestorer({ crypto: { decrypt() { throw new Error('ne doit pas déchiffrer') } } })

    await assert.rejects(
      () => restorer.restoreToStaging({
        backupDirectory,
        stagingRoot: activeCaDirectory,
        enrollmentCa: { certificateFile, privateKeyFile },
      }),
      /cible.*active|staging.*distinct/i,
    )
    assert.equal((await stat(certificateFile)).isFile(), true)
    assert.equal((await stat(privateKeyFile)).isFile(), true)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('refuse une paire CA staging dont le certificat et la clé privée ne correspondent pas', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-restore-'))
  try {
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const stagingRoot = path.join(temporaryRoot, 'ca-staging')
    const activeDirectory = path.join(temporaryRoot, 'active-ca')
    const keyFile = path.join(temporaryRoot, 'backup.key')
    const first = await createEnrollmentCryptoSpike({ deviceId: '11111111-1111-4111-8111-111111111111' })
    const second = await createEnrollmentCryptoSpike({ deviceId: '22222222-2222-4222-8222-222222222222' })
    await Promise.all([
      mkdir(path.join(backupDirectory, 'enrollment-ca'), { recursive: true }),
      mkdir(activeDirectory),
    ])
    await Promise.all([
      writeFile(keyFile, randomBytes(32)),
      writeFile(path.join(activeDirectory, 'certificate.pem'), first.caCertificatePem),
      writeFile(path.join(activeDirectory, 'private-key.pem'), first.privateKeyPem),
    ])
    const crypto = createBackupCrypto({ keyFile })
    await Promise.all([
      writeFile(path.join(backupDirectory, 'enrollment-ca', 'certificate.pem.aesgcm'), crypto.encrypt(Buffer.from(first.certificatePem))),
      writeFile(path.join(backupDirectory, 'enrollment-ca', 'private-key.pem.aesgcm'), crypto.encrypt(Buffer.from(second.privateKeyPem))),
    ])
    const restorer = createBackupCaRestorer({ crypto })

    await assert.rejects(
      () => restorer.restoreToStaging({
        backupDirectory,
        stagingRoot,
        enrollmentCa: {
          certificateFile: path.join(activeDirectory, 'certificate.pem'),
          privateKeyFile: path.join(activeDirectory, 'private-key.pem'),
        },
      }),
      /paire.*incohérente|certificat.*clé/i,
    )
    await assert.rejects(stat(stagingRoot), { code: 'ENOENT' })
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('restaure une paire CA cohérente uniquement sous un staging absent', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-restore-'))
  try {
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const stagingRoot = path.join(temporaryRoot, 'ca-staging')
    const activeDirectory = path.join(temporaryRoot, 'active-ca')
    const keyFile = path.join(temporaryRoot, 'backup.key')
    const material = await createEnrollmentCryptoSpike({ deviceId: '33333333-3333-4333-8333-333333333333' })
    await Promise.all([
      mkdir(path.join(backupDirectory, 'enrollment-ca'), { recursive: true }),
      mkdir(activeDirectory),
    ])
    await Promise.all([
      writeFile(keyFile, randomBytes(32)),
      writeFile(path.join(activeDirectory, 'certificate.pem'), material.caCertificatePem),
      writeFile(path.join(activeDirectory, 'private-key.pem'), material.privateKeyPem),
    ])
    const crypto = createBackupCrypto({ keyFile })
    await Promise.all([
      writeFile(path.join(backupDirectory, 'enrollment-ca', 'certificate.pem.aesgcm'), crypto.encrypt(Buffer.from(material.certificatePem))),
      writeFile(path.join(backupDirectory, 'enrollment-ca', 'private-key.pem.aesgcm'), crypto.encrypt(Buffer.from(material.privateKeyPem))),
    ])

    const restored = await createBackupCaRestorer({ crypto }).restoreToStaging({
      backupDirectory,
      stagingRoot,
      enrollmentCa: {
        certificateFile: path.join(activeDirectory, 'certificate.pem'),
        privateKeyFile: path.join(activeDirectory, 'private-key.pem'),
      },
    })

    assert.deepEqual(restored, {
      certificateFile: path.join(stagingRoot, 'certificate.pem'),
      privateKeyFile: path.join(stagingRoot, 'private-key.pem'),
    })
    assert.deepEqual(await readFile(path.join(stagingRoot, 'certificate.pem')), Buffer.from(material.certificatePem))
    assert.deepEqual(await readFile(path.join(stagingRoot, 'private-key.pem')), Buffer.from(material.privateKeyPem))
    assert.deepEqual(await readFile(path.join(activeDirectory, 'certificate.pem')), Buffer.from(material.caCertificatePem))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})

test('la paire Ed25519 produite par le spike est vérifiable par WebCrypto', async () => {
  const material = await createEnrollmentCryptoSpike({ deviceId: '44444444-4444-4444-8444-444444444444' })
  const certificate = new X509Certificate(material.certificatePem)
  const privateKeyDer = Buffer.from(material.privateKeyPem.replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, ''), 'base64')
  const privateKey = await webcrypto.subtle.importKey('pkcs8', privateKeyDer, { name: 'Ed25519' }, false, ['sign'])
  const publicKey = await webcrypto.subtle.importKey('spki', certificate.publicKey.export({ type: 'spki', format: 'der' }), { name: 'Ed25519' }, false, ['verify'])
  const challenge = randomBytes(32)
  const signature = await webcrypto.subtle.sign('Ed25519', privateKey, challenge)
  assert.equal(await webcrypto.subtle.verify('Ed25519', publicKey, signature, challenge), true)
})

test('nettoie le staging CA si la publication de la clé privée échoue après le certificat', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'mlc-ca-restore-'))
  try {
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const stagingRoot = path.join(temporaryRoot, 'ca-staging')
    const activeDirectory = path.join(temporaryRoot, 'active-ca')
    const keyFile = path.join(temporaryRoot, 'backup.key')
    const material = await createEnrollmentCryptoSpike({ deviceId: '55555555-5555-4555-8555-555555555555' })
    await Promise.all([mkdir(path.join(backupDirectory, 'enrollment-ca'), { recursive: true }), mkdir(activeDirectory)])
    await Promise.all([
      writeFile(keyFile, randomBytes(32)),
      writeFile(path.join(activeDirectory, 'certificate.pem'), material.caCertificatePem),
      writeFile(path.join(activeDirectory, 'private-key.pem'), material.privateKeyPem),
    ])
    const crypto = createBackupCrypto({ keyFile })
    await Promise.all([
      writeFile(path.join(backupDirectory, 'enrollment-ca', 'certificate.pem.aesgcm'), crypto.encrypt(Buffer.from(material.certificatePem))),
      writeFile(path.join(backupDirectory, 'enrollment-ca', 'private-key.pem.aesgcm'), crypto.encrypt(Buffer.from(material.privateKeyPem))),
    ])
    const filesystem = {
      mkdir,
      readFile,
      rm,
      async writeFile(filePath, content, options) {
        if (path.basename(filePath) === 'private-key.pem') throw new Error('échec injecté')
        return writeFile(filePath, content, options)
      },
    }

    await assert.rejects(
      () => createBackupCaRestorer({ crypto, filesystem }).restoreToStaging({
        backupDirectory,
        stagingRoot,
        enrollmentCa: {
          certificateFile: path.join(activeDirectory, 'certificate.pem'),
          privateKeyFile: path.join(activeDirectory, 'private-key.pem'),
        },
      }),
      /échec injecté/,
    )
    await assert.rejects(stat(stagingRoot), { code: 'ENOENT' })
    assert.deepEqual(await readFile(path.join(activeDirectory, 'certificate.pem')), Buffer.from(material.caCertificatePem))
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
})
