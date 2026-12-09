import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const SHA256 = /^[a-f0-9]{64}$/
const ENROLLMENT_CA_DIRECTORY = 'enrollment-ca'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function requirePath(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} est requis.`)
}

function normalizeMaterial(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => !new Set(['sha256', 'byteSize', 'publicKeySha256']).has(key))
    || typeof value.sha256 !== 'string' || !SHA256.test(value.sha256)
    || !Number.isSafeInteger(value.byteSize) || value.byteSize < 1
    || typeof value.publicKeySha256 !== 'string' || !SHA256.test(value.publicKeySha256)) {
    throw new Error('Métadonnées CA externes invalides.')
  }
  return Object.freeze({ sha256: value.sha256, byteSize: value.byteSize, publicKeySha256: value.publicKeySha256 })
}

function normalizeEnrollmentCa(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => key !== 'certificate' && key !== 'privateKey')) {
    throw new Error('Métadonnées CA externes invalides.')
  }
  return Object.freeze({
    certificate: normalizeMaterial(value.certificate, 'enrollmentCa.certificate'),
    privateKey: normalizeMaterial(value.privateKey, 'enrollmentCa.privateKey'),
  })
}

async function readRegularFile(filePath) {
  const metadata = await lstat(filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Matière CA externe invalide.')
  return readFile(filePath)
}

function assertIntegrity(content, expected) {
  if (content.byteLength !== expected.byteSize || sha256(content) !== expected.sha256) {
    throw new Error('Matière CA externe invalide.')
  }
}

export function createBackupCaExporter({ crypto, createId = randomUUID } = {}) {
  if (!crypto || typeof crypto.encrypt !== 'function') throw new Error('crypto.encrypt est requis.')
  if (typeof createId !== 'function') throw new Error('createId doit être une fonction.')

  return Object.freeze({
    async exportToStaging({ stagingRoot, certificateFile, privateKeyFile, enrollmentCa } = {}) {
      requirePath(stagingRoot, 'stagingRoot')
      requirePath(certificateFile, 'certificateFile')
      requirePath(privateKeyFile, 'privateKeyFile')
      const expected = normalizeEnrollmentCa(enrollmentCa)
      const finalDirectory = path.join(stagingRoot, ENROLLMENT_CA_DIRECTORY)
      const temporaryDirectory = path.join(stagingRoot, `.${ENROLLMENT_CA_DIRECTORY}-${createId()}`)

      try {
        const staging = await lstat(stagingRoot)
        if (!staging.isDirectory() || staging.isSymbolicLink()) throw new Error('Le staging CA doit être un répertoire régulier existant.')
        await lstat(finalDirectory)
        throw new Error('La publication CA existe déjà.')
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }

      try {
        const certificate = await readRegularFile(certificateFile)
        assertIntegrity(certificate, expected.certificate)
        const privateKey = await readRegularFile(privateKeyFile)
        assertIntegrity(privateKey, expected.privateKey)
        await mkdir(temporaryDirectory, { mode: 0o700 })
        await Promise.all([
          writeFile(path.join(temporaryDirectory, 'certificate.pem.aesgcm'), crypto.encrypt(certificate), { mode: 0o600 }),
          writeFile(path.join(temporaryDirectory, 'private-key.pem.aesgcm'), crypto.encrypt(privateKey), { mode: 0o600 }),
        ])
        await rename(temporaryDirectory, finalDirectory)
        return expected
      } catch {
        await rm(temporaryDirectory, { recursive: true, force: true })
        throw new Error('Export CA externe refusé.')
      }
    },
  })
}
