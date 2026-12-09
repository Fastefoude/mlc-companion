import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseBackupManifest } from './backup-manifest.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function requirePath(value, field) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${field} est requis.`)
}

function requireBackupId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('backupId doit être un UUID.')
}

async function assertRestoredCaMatchesManifest({ restoredCa, enrollmentCa, filesystem }) {
  try {
    const certificate = await filesystem.readFile(restoredCa.certificateFile)
    const privateKey = await filesystem.readFile(restoredCa.privateKeyFile)
    const publicKeySha256 = sha256(new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' }))
    if (certificate.byteLength !== enrollmentCa.certificate.byteSize
      || sha256(certificate) !== enrollmentCa.certificate.sha256
      || publicKeySha256 !== enrollmentCa.certificate.publicKeySha256
      || privateKey.byteLength !== enrollmentCa.privateKey.byteSize
      || sha256(privateKey) !== enrollmentCa.privateKey.sha256
      || publicKeySha256 !== enrollmentCa.privateKey.publicKeySha256) {
      throw new Error('Métadonnées divergentes.')
    }
  } catch {
    throw new Error('La matière CA restaurée ne correspond pas au manifeste.')
  }
}

export function createBackupStagingVerifier({
  crypto,
  postgresRestorer,
  artifactRestorer,
  caRestorer,
  verifyRestoredStaging,
  createId = randomUUID,
  filesystem = { readFile, writeFile },
} = {}) {
  if (!crypto || typeof crypto.decrypt !== 'function' || typeof crypto.encrypt !== 'function') throw new Error('crypto AES-GCM est requis.')
  if (!postgresRestorer || typeof postgresRestorer.restore !== 'function') throw new Error('postgresRestorer.restore est requis.')
  if (!artifactRestorer || typeof artifactRestorer.restoreToStaging !== 'function') throw new Error('artifactRestorer.restoreToStaging est requis.')
  if (typeof verifyRestoredStaging !== 'function') throw new Error('verifyRestoredStaging est requis.')
  if (typeof createId !== 'function') throw new Error('createId doit être une fonction.')
  if (!filesystem || typeof filesystem.readFile !== 'function' || typeof filesystem.writeFile !== 'function') {
    throw new Error('filesystem doit fournir readFile et writeFile.')
  }

  return Object.freeze({
    async verify({ backupDirectory, backupId, stagingDatabaseName, stagingArtifactRoot, stagingCaRoot, enrollmentCa } = {}) {
      requirePath(backupDirectory, 'backupDirectory')
      requireBackupId(backupId)
      requirePath(stagingDatabaseName, 'stagingDatabaseName')
      requirePath(stagingArtifactRoot, 'stagingArtifactRoot')
      const backupPath = path.resolve(backupDirectory)
      if (path.basename(backupPath) !== backupId) throw new Error('Le répertoire de sauvegarde ne correspond pas à backupId.')

      const manifestPlaintext = crypto.decrypt(await filesystem.readFile(path.join(backupPath, 'manifest.json.aesgcm')))
      const manifest = parseBackupManifest(manifestPlaintext)
      if (![2, 3].includes(manifest.formatVersion) || manifest.backupId !== backupId) throw new Error('Le manifeste de sauvegarde est incompatible.')
      if (manifest.formatVersion === 3) {
        requirePath(stagingCaRoot, 'stagingCaRoot')
        if (!enrollmentCa || typeof enrollmentCa !== 'object') throw new Error('enrollmentCa est requis pour une archive CA.')
        if (!caRestorer || typeof caRestorer.restoreToStaging !== 'function') throw new Error('caRestorer.restoreToStaging est requis pour une archive CA.')
      }
      const dump = crypto.decrypt(await filesystem.readFile(path.join(backupPath, 'postgres.dump.aesgcm')))
      if (dump.byteLength !== manifest.dump.byteSize || sha256(dump) !== manifest.dump.sha256) {
        throw new Error('Le dump chiffré ne correspond pas au manifeste.')
      }

      await postgresRestorer.restore({ databaseName: stagingDatabaseName, dump })
      const artifacts = await artifactRestorer.restoreToStaging({
        backupDirectory: backupPath,
        stagingRoot: stagingArtifactRoot,
        artifacts: manifest.artifacts,
      })
      await verifyRestoredStaging({ stagingDatabaseName, stagingArtifactRoot, manifest, artifacts })
      if (manifest.formatVersion === 3) {
        const restoredCa = await caRestorer.restoreToStaging({
          backupDirectory: backupPath,
          stagingRoot: stagingCaRoot,
          enrollmentCa,
        })
        await assertRestoredCaMatchesManifest({
          restoredCa,
          enrollmentCa: manifest.enrollmentCa,
          filesystem,
        })
      }

      const receipt = Buffer.from(JSON.stringify({
        formatVersion: 1,
        backupId,
        verifiedAt: new Date().toISOString(),
        verificationLevel: 'staging-restore',
        manifestSha256: sha256(manifestPlaintext),
      }), 'utf8')
      await filesystem.writeFile(
        path.join(backupPath, 'verification.json.aesgcm'),
        crypto.encrypt(receipt),
        { flag: 'wx', mode: 0o600 },
      )
      return Object.freeze({ backupId, verified: true })
    },
  })
}
