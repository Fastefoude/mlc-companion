import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'

const FORMAT_MAGIC = Buffer.from('MLCBK1', 'ascii')
const IV_LENGTH = 12
const TAG_LENGTH = 16
const KEY_LENGTH = 32

function requireBuffer(value, field) {
  if (!Buffer.isBuffer(value)) throw new Error(`${field} doit être un Buffer.`)
}

function loadKey({ keyFile, readFile = readFileSync } = {}) {
  if (typeof keyFile !== 'string' || keyFile.length === 0) {
    throw new Error('keyFile est requis.')
  }
  const key = readFile(keyFile)
  if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) {
    throw new Error('La clé de sauvegarde doit contenir exactement 32 octets.')
  }
  return key
}

export function createBackupCrypto(options = {}) {
  const key = loadKey(options)

  return Object.freeze({
    encrypt(plaintext) {
      requireBuffer(plaintext, 'plaintext')
      const iv = randomBytes(IV_LENGTH)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(FORMAT_MAGIC)
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([FORMAT_MAGIC, iv, tag, ciphertext])
    },

    decrypt(envelope) {
      requireBuffer(envelope, 'enveloppe de sauvegarde')
      if (envelope.length < FORMAT_MAGIC.length + IV_LENGTH + TAG_LENGTH
        || !envelope.subarray(0, FORMAT_MAGIC.length).equals(FORMAT_MAGIC)) {
        throw new Error('Format de sauvegarde chiffrée invalide.')
      }
      const offset = FORMAT_MAGIC.length
      const iv = envelope.subarray(offset, offset + IV_LENGTH)
      const tag = envelope.subarray(offset + IV_LENGTH, offset + IV_LENGTH + TAG_LENGTH)
      const ciphertext = envelope.subarray(offset + IV_LENGTH + TAG_LENGTH)
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv)
        decipher.setAAD(FORMAT_MAGIC)
        decipher.setAuthTag(tag)
        return Buffer.concat([decipher.update(ciphertext), decipher.final()])
      } catch {
        throw new Error('Échec d’authentification de la sauvegarde chiffrée.')
      }
    },
  })
}
