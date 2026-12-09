import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupCrypto } from '../src/backup-crypto.mjs'

async function withTemporaryDirectory(work) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-crypto-'))
  try {
    await work(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('chiffre et déchiffre un payload AES-256-GCM avec une clé externe de 32 octets', async () => {
  await withTemporaryDirectory(async (directory) => {
    const keyFile = path.join(directory, 'backup.key')
    const plaintext = Buffer.from('manifest MLC sans secret\n', 'utf8')
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 })

    const crypto = createBackupCrypto({ keyFile })
    const encrypted = crypto.encrypt(plaintext)

    assert.equal(Buffer.isBuffer(encrypted), true)
    assert.notDeepEqual(encrypted, plaintext)
    assert.deepEqual(crypto.decrypt(encrypted), plaintext)
  })
})

test('refuse une clé hors contrat et un ciphertext AES-GCM altéré', async () => {
  await withTemporaryDirectory(async (directory) => {
    const shortKeyFile = path.join(directory, 'short.key')
    await writeFile(shortKeyFile, randomBytes(31), { mode: 0o600 })
    assert.throws(() => createBackupCrypto({ keyFile: shortKeyFile }), /32 octets/)

    const keyFile = path.join(directory, 'backup.key')
    await writeFile(keyFile, randomBytes(32), { mode: 0o600 })
    const crypto = createBackupCrypto({ keyFile })
    const encrypted = crypto.encrypt(Buffer.from('payload authentifié', 'utf8'))
    encrypted[encrypted.length - 1] ^= 0x01

    assert.throws(() => crypto.decrypt(encrypted), /authentification|sauvegarde/i)
  })
})
