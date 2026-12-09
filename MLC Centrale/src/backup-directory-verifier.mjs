import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseBackupManifest } from './backup-manifest.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function isUtcInstant(value) {
  return typeof value === 'string' && ISO_TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value
}

async function readRegularFile(filePath) {
  const metadata = await lstat(filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Enveloppe de sauvegarde invalide.')
  return readFile(filePath)
}

function incomplete(backupId) {
  return Object.freeze({ backupId, createdAt: null, complete: false, verified: false })
}

function parseVerificationReceipt(plaintext, { backupId, createdAt, manifestSha256 }) {
  let receipt
  try {
    receipt = JSON.parse(plaintext.toString('utf8'))
  } catch {
    return false
  }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
    || Object.keys(receipt).some((key) => !new Set(['formatVersion', 'backupId', 'verifiedAt', 'verificationLevel', 'manifestSha256']).has(key))) {
    return false
  }
  return receipt.formatVersion === 1
    && receipt.backupId === backupId
    && isUtcInstant(receipt.verifiedAt)
    && Date.parse(receipt.verifiedAt) >= Date.parse(createdAt)
    && receipt.verificationLevel === 'staging-restore'
    && typeof receipt.manifestSha256 === 'string'
    && SHA256.test(receipt.manifestSha256)
    && receipt.manifestSha256 === manifestSha256
}

export function createBackupDirectoryVerifier({ crypto } = {}) {
  if (!crypto || typeof crypto.decrypt !== 'function') throw new Error('crypto.decrypt est requis.')

  return Object.freeze({
    async inspect({ backupDirectory } = {}) {
      if (typeof backupDirectory !== 'string' || backupDirectory.length === 0) throw new Error('backupDirectory est requis.')
      const backupPath = path.resolve(backupDirectory)
      const backupId = path.basename(backupPath)
      if (!UUID.test(backupId)) return incomplete(backupId)
      try {
        const directory = await lstat(backupPath)
        if (!directory.isDirectory() || directory.isSymbolicLink()) return incomplete(backupId)
        const manifestPlaintext = crypto.decrypt(await readRegularFile(path.join(backupPath, 'manifest.json.aesgcm')))
        const manifest = parseBackupManifest(manifestPlaintext)
        if (manifest.backupId !== backupId) return incomplete(backupId)
        const dump = crypto.decrypt(await readRegularFile(path.join(backupPath, 'postgres.dump.aesgcm')))
        if (dump.byteLength !== manifest.dump.byteSize || sha256(dump) !== manifest.dump.sha256) return incomplete(backupId)
        const artifactDirectory = path.join(backupPath, 'artifacts')
        const artifactsMetadata = await lstat(artifactDirectory)
        if (!artifactsMetadata.isDirectory() || artifactsMetadata.isSymbolicLink()) return incomplete(backupId)
        for (const artifact of manifest.artifacts) {
          const content = crypto.decrypt(await readRegularFile(path.join(artifactDirectory, `${artifact.storageKey}.aesgcm`)))
          if (content.byteLength !== artifact.byteSize || sha256(content) !== artifact.sha256) return incomplete(backupId)
        }
        if (manifest.formatVersion === 3) {
          const caDirectory = path.join(backupPath, 'enrollment-ca')
          const caMetadata = await lstat(caDirectory)
          if (!caMetadata.isDirectory() || caMetadata.isSymbolicLink()) return incomplete(backupId)
          for (const [filename, expected] of [['certificate.pem.aesgcm', manifest.enrollmentCa.certificate], ['private-key.pem.aesgcm', manifest.enrollmentCa.privateKey]]) {
            const content = crypto.decrypt(await readRegularFile(path.join(caDirectory, filename)))
            if (content.byteLength !== expected.byteSize || sha256(content) !== expected.sha256) return incomplete(backupId)
          }
        }
        if (manifest.formatVersion !== 2 && manifest.formatVersion !== 3) {
          return Object.freeze({ backupId, createdAt: null, complete: true, verified: false })
        }
        let verified = false
        try {
          const receipt = crypto.decrypt(await readRegularFile(path.join(backupPath, 'verification.json.aesgcm')))
          verified = parseVerificationReceipt(receipt, {
            backupId,
            createdAt: manifest.createdAt,
            manifestSha256: sha256(manifestPlaintext),
          })
        } catch {
          verified = false
        }
        return Object.freeze({ backupId, createdAt: manifest.createdAt, complete: true, verified })
      } catch {
        return incomplete(backupId)
      }
    },
  })
}
