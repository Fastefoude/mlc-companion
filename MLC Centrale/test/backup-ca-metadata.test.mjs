import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, X509Certificate } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupCaMetadata } from '../src/backup-ca-metadata.mjs'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function publicKeySha256(publicKey) {
  return sha256(publicKey.export({ type: 'spki', format: 'der' }))
}

test('inspecte une paire CA externe sans exposer son contenu', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-ca-metadata-'))
  try {
    const material = await createEnrollmentCryptoSpike({ deviceId: randomUUID() })
    const privateKeyPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
    const certificateFile = path.join(directory, 'enrollment-ca-cert.pem')
    const privateKeyFile = path.join(directory, 'enrollment-ca-key.pem')
    await Promise.all([
      writeFile(certificateFile, material.caCertificatePem, { mode: 0o600 }),
      writeFile(privateKeyFile, privateKeyPem, { mode: 0o600 }),
    ])

    const metadata = await createBackupCaMetadata().inspect({ certificateFile, privateKeyFile })

    assert.deepEqual(metadata, {
      certificate: {
        sha256: sha256(material.caCertificatePem),
        byteSize: Buffer.byteLength(material.caCertificatePem),
        publicKeySha256: publicKeySha256(new X509Certificate(material.caCertificatePem).publicKey),
      },
      privateKey: {
        sha256: sha256(privateKeyPem),
        byteSize: Buffer.byteLength(privateKeyPem),
        publicKeySha256: publicKeySha256(createPublicKey(createPrivateKey(privateKeyPem))),
      },
    })
    assert.doesNotMatch(JSON.stringify(metadata), /-----BEGIN|-----END/i)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('accepte deux fichiers distincts lorsque le système ne rapporte pas d inode', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-ca-noino-'))
  try {
    const material = await createEnrollmentCryptoSpike({ deviceId: randomUUID() })
    const privateKeyPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
    const certificateFile = path.join(directory, 'enrollment-ca-cert.pem')
    const privateKeyFile = path.join(directory, 'enrollment-ca-key.pem')
    await Promise.all([
      writeFile(certificateFile, material.caCertificatePem, { mode: 0o600 }),
      writeFile(privateKeyFile, privateKeyPem, { mode: 0o600 }),
    ])

    const withoutInode = {
      async lstat(filePath) {
        const stat = await lstat(filePath)
        return {
          isFile: () => stat.isFile(),
          isSymbolicLink: () => stat.isSymbolicLink(),
          dev: 0,
          ino: 0,
        }
      },
      readFile: (filePath) => readFile(filePath),
    }

    const metadata = await createBackupCaMetadata({ filesystem: withoutInode })
      .inspect({ certificateFile, privateKeyFile })
    assert.equal(metadata.certificate.byteSize, Buffer.byteLength(material.caCertificatePem))
    assert.equal(metadata.privateKey.byteSize, Buffer.byteLength(privateKeyPem))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('refuse une source CA symbolique avant toute lecture', async () => {
  let reads = 0
  const metadata = createBackupCaMetadata({
    filesystem: {
      async lstat() {
        return { isFile: () => true, isSymbolicLink: () => true }
      },
      async readFile() {
        reads += 1
        return Buffer.from('inattendu', 'utf8')
      },
    },
  })

  await assert.rejects(
    metadata.inspect({ certificateFile: 'C:/external/ca-cert.pem', privateKeyFile: 'C:/external/ca-key.pem' }),
    /Matière CA externe invalide/,
  )
  assert.equal(reads, 0)
})

test('refuse une paire CA partielle avant tout accès au système de fichiers', async () => {
  let stats = 0
  let reads = 0
  const metadata = createBackupCaMetadata({
    filesystem: {
      async lstat() {
        stats += 1
        return { isFile: () => true, isSymbolicLink: () => false }
      },
      async readFile() {
        reads += 1
        return Buffer.from('inattendu', 'utf8')
      },
    },
  })

  await assert.rejects(
    metadata.inspect({ certificateFile: 'C:/external/ca-cert.pem' }),
    /Matière CA externe invalide/,
  )
  assert.equal(stats, 0)
  assert.equal(reads, 0)
})

test('refuse des sources CA identiques avant tout accès au système de fichiers', async () => {
  let stats = 0
  let reads = 0
  const metadata = createBackupCaMetadata({
    filesystem: {
      async lstat() {
        stats += 1
        return { isFile: () => true, isSymbolicLink: () => false }
      },
      async readFile() {
        reads += 1
        return Buffer.from('inattendu', 'utf8')
      },
    },
  })

  await assert.rejects(
    metadata.inspect({ certificateFile: 'C:/external/same.pem', privateKeyFile: 'C:/external/same.pem' }),
    /Matière CA externe invalide/,
  )
  assert.equal(stats, 0)
  assert.equal(reads, 0)
})

test('refuse un certificat CA invalide avant de lire la clé privée', async () => {
  const certificateFile = 'C:/external/invalid-ca-cert.pem'
  const privateKeyFile = 'C:/external/ca-key.pem'
  const reads = []
  const metadata = createBackupCaMetadata({
    filesystem: {
      async lstat() {
        return { isFile: () => true, isSymbolicLink: () => false }
      },
      async readFile(filePath) {
        reads.push(filePath)
        return Buffer.from('matière invalide', 'utf8')
      },
    },
  })

  await assert.rejects(
    metadata.inspect({ certificateFile, privateKeyFile }),
    /Matière CA externe invalide/,
  )
  assert.deepEqual(reads, [certificateFile])
})

test('refuse deux sources CA distinctes qui désignent le même fichier avant lecture', async () => {
  let reads = 0
  const metadata = createBackupCaMetadata({
    filesystem: {
      async lstat() {
        return { isFile: () => true, isSymbolicLink: () => false, dev: 7, ino: 42 }
      },
      async readFile() {
        reads += 1
        return Buffer.from('inattendu', 'utf8')
      },
    },
  })

  await assert.rejects(
    metadata.inspect({ certificateFile: 'C:/external/ca-cert.pem', privateKeyFile: 'C:/external/ca-key.pem' }),
    /Matière CA externe invalide/,
  )
  assert.equal(reads, 0)
})

test('refuse une source CA de type répertoire avant toute lecture', async () => {
  let reads = 0
  const metadata = createBackupCaMetadata({
    filesystem: {
      async lstat() {
        return { isFile: () => false, isSymbolicLink: () => false }
      },
      async readFile() {
        reads += 1
        return Buffer.from('inattendu', 'utf8')
      },
    },
  })

  await assert.rejects(
    metadata.inspect({ certificateFile: 'C:/external/ca-directory', privateKeyFile: 'C:/external/ca-key.pem' }),
    /Matière CA externe invalide/,
  )
  assert.equal(reads, 0)
})

test('expurge une clé CA invalide', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-ca-invalid-key-'))
  const privateKeyFile = path.join(directory, 'private-key-should-not-leak.pem')
  try {
    const material = await createEnrollmentCryptoSpike({ deviceId: randomUUID() })
    const certificateFile = path.join(directory, 'certificate.pem')
    const invalidPrivateKey = 'private-key-content-should-not-leak'
    await Promise.all([
      writeFile(certificateFile, material.caCertificatePem, { mode: 0o600 }),
      writeFile(privateKeyFile, invalidPrivateKey, { mode: 0o600 }),
    ])

    await assert.rejects(
      createBackupCaMetadata().inspect({ certificateFile, privateKeyFile }),
      (error) => {
        assert.match(error.message, /^Matière CA externe invalide\.$/)
        assert.doesNotMatch(error.message, /private-key-content-should-not-leak|private-key-should-not-leak/i)
        return true
      },
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('tolère une indisponibilité transitoire de lstat sur un fichier fraîchement écrit', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-ca-transient-'))
  try {
    const material = await createEnrollmentCryptoSpike({ deviceId: randomUUID() })
    const privateKeyPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
    const certificateFile = path.join(directory, 'ca-cert.pem')
    const privateKeyFile = path.join(directory, 'ca-key.pem')
    await Promise.all([
      writeFile(certificateFile, material.caCertificatePem, { mode: 0o600 }),
      writeFile(privateKeyFile, privateKeyPem, { mode: 0o600 }),
    ])

    let attempts = 0
    const flaky = {
      async lstat(target) {
        attempts += 1
        if (attempts <= 2) {
          const error = new Error('resource busy')
          error.code = 'EBUSY'
          throw error
        }
        return lstat(target)
      },
      readFile: (target) => readFile(target),
    }

    const metadata = await createBackupCaMetadata({ filesystem: flaky })
      .inspect({ certificateFile, privateKeyFile })
    assert.equal(metadata.certificate.byteSize, Buffer.byteLength(material.caCertificatePem))
    // 4 lstat attendus (paire + lecture de chaque fichier), plus 2 échecs transitoires absorbés.
    assert.equal(attempts, 6, 'les échecs transitoires doivent être absorbés puis les 4 contrôles aboutir')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('refuse toujours lorsque lstat échoue durablement', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-ca-persistent-'))
  try {
    const certificateFile = path.join(directory, 'ca-cert.pem')
    const privateKeyFile = path.join(directory, 'ca-key.pem')
    await Promise.all([writeFile(certificateFile, 'x', { mode: 0o600 }), writeFile(privateKeyFile, 'y', { mode: 0o600 })])

    const broken = {
      async lstat() {
        const error = new Error('resource busy')
        error.code = 'EBUSY'
        throw error
      },
      readFile: (target) => readFile(target),
    }

    await assert.rejects(
      createBackupCaMetadata({ filesystem: broken }).inspect({ certificateFile, privateKeyFile }),
      /^Error: Matière CA externe invalide\.$/,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
