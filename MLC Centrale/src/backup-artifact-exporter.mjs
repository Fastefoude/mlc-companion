import { createHash, randomUUID } from 'node:crypto'
import { constants, copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises'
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

async function inspectAndHash(filePath, unavailableMessage) {
  let details
  try {
    details = await stat(filePath)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new Error(unavailableMessage)
    throw error
  }
  if (!details.isFile()) throw new Error(unavailableMessage)
  const hash = createHash('sha256')
  const handle = await open(filePath, 'r')
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk)
  } finally {
    await handle.close()
  }
  return Object.freeze({ byteSize: details.size, sha256: hash.digest('hex') })
}

function assertIntegrity(actual, expected) {
  if (actual.byteSize !== expected.byteSize || actual.sha256 !== expected.sha256) {
    throw new Error('La taille ou hash de l’artefact ne correspond pas aux métadonnées PostgreSQL.')
  }
}

export function createBackupArtifactExporter({ sourceRoot, createId = randomUUID } = {}) {
  requirePath(sourceRoot, 'sourceRoot')
  if (typeof createId !== 'function') throw new Error('createId doit être une fonction.')

  return Object.freeze({
    async exportToStaging({ stagingRoot, artifacts } = {}) {
      requirePath(stagingRoot, 'stagingRoot')
      if (!Array.isArray(artifacts)) throw new Error('artifacts doit être un tableau.')
      const normalized = artifacts.map(normalizeArtifact)
      const keys = new Set()
      for (const artifact of normalized) {
        if (keys.has(artifact.storageKey)) throw new Error('Un artefact ne peut être exporté qu’une fois.')
        keys.add(artifact.storageKey)
      }

      try {
        await mkdir(stagingRoot, { mode: 0o700 })
      } catch (error) {
        if (error?.code === 'EEXIST') throw new Error('Le staging d’artefacts doit être absent avant export.')
        throw error
      }

      try {
        const artifactsRoot = path.join(stagingRoot, 'artifacts')
        await mkdir(artifactsRoot, { mode: 0o700 })
        for (const artifact of normalized) {
          const sourcePath = path.join(sourceRoot, artifact.storageKey)
          assertIntegrity(await inspectAndHash(sourcePath, 'Artefact source inaccessible.'), artifact)
          const temporaryPath = path.join(artifactsRoot, `.incoming-${createId()}`)
          const targetPath = path.join(artifactsRoot, artifact.storageKey)
          try {
            await copyFile(sourcePath, temporaryPath, constants.COPYFILE_EXCL)
            assertIntegrity(await inspectAndHash(temporaryPath, 'Copie temporaire d’artefact inaccessible.'), artifact)
            await rename(temporaryPath, targetPath)
            assertIntegrity(await inspectAndHash(targetPath, 'Artefact de staging inaccessible.'), artifact)
          } finally {
            await rm(temporaryPath, { force: true })
          }
        }
        return Object.freeze(normalized)
      } catch (error) {
        await rm(stagingRoot, { recursive: true, force: true })
        throw error
      }
    },
  })
}
