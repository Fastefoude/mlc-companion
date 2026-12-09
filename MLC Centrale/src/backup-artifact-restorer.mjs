import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/

function requirePath(value, field) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${field} est requis.`)
}

function normalizeArtifact(input) {
  if (typeof input?.artifactId !== 'string' || !UUID.test(input.artifactId)) throw new Error('artifactId invalide.')
  if (typeof input.storageKey !== 'string' || !SHA256.test(input.storageKey)) throw new Error('storageKey invalide.')
  if (typeof input.sha256 !== 'string' || !SHA256.test(input.sha256)) throw new Error('sha256 invalide.')
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 1) throw new Error('byteSize invalide.')
  return Object.freeze({ artifactId: input.artifactId, storageKey: input.storageKey, sha256: input.sha256, byteSize: input.byteSize })
}

function inspectBuffer(content, artifact) {
  const sha256 = createHash('sha256').update(content).digest('hex')
  if (content.byteLength !== artifact.byteSize || sha256 !== artifact.sha256) {
    throw new Error('La taille ou hash de l’artefact restauré ne correspond pas au manifeste.')
  }
}

async function inspectFile(filePath, artifact) {
  const details = await stat(filePath)
  if (!details.isFile()) throw new Error('Artefact restauré inaccessible.')
  if (details.size !== artifact.byteSize) throw new Error('La taille ou hash de l’artefact restauré ne correspond pas au manifeste.')
  const content = await readFile(filePath)
  inspectBuffer(content, artifact)
}

export function createBackupArtifactRestorer({ crypto, createId = randomUUID } = {}) {
  if (!crypto || typeof crypto.decrypt !== 'function') throw new Error('crypto.decrypt est requis.')
  if (typeof createId !== 'function') throw new Error('createId doit être une fonction.')

  return Object.freeze({
    async restoreToStaging({ backupDirectory, stagingRoot, artifacts } = {}) {
      requirePath(backupDirectory, 'backupDirectory')
      requirePath(stagingRoot, 'stagingRoot')
      if (!Array.isArray(artifacts)) throw new Error('artifacts doit être un tableau.')
      const backupPath = path.resolve(backupDirectory)
      const stagingPath = path.resolve(stagingRoot)
      if (stagingPath === backupPath || stagingPath.startsWith(`${backupPath}${path.sep}`)) {
        throw new Error('Le staging de restauration doit être distinct de la sauvegarde.')
      }
      const normalized = artifacts.map(normalizeArtifact)
      const keys = new Set()
      for (const artifact of normalized) {
        if (keys.has(artifact.storageKey)) throw new Error('Un artefact ne peut être restauré qu’une fois.')
        keys.add(artifact.storageKey)
      }
      try {
        await mkdir(stagingPath, { mode: 0o700 })
      } catch (error) {
        if (error?.code === 'EEXIST') throw new Error('Le staging de restauration doit être absent avant restauration.')
        throw error
      }
      try {
        for (const artifact of normalized) {
          const envelope = await readFile(path.join(backupPath, 'artifacts', `${artifact.storageKey}.aesgcm`))
          const content = crypto.decrypt(envelope)
          inspectBuffer(content, artifact)
          const temporaryPath = path.join(stagingPath, `.incoming-${createId()}`)
          const targetPath = path.join(stagingPath, artifact.storageKey)
          try {
            await writeFile(temporaryPath, content, { flag: 'wx', mode: 0o600 })
            await inspectFile(temporaryPath, artifact)
            await rename(temporaryPath, targetPath)
            await inspectFile(targetPath, artifact)
          } finally {
            await rm(temporaryPath, { force: true })
          }
        }
        return Object.freeze(normalized)
      } catch (error) {
        await rm(stagingPath, { recursive: true, force: true })
        throw error
      }
    },
  })
}
