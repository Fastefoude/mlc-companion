import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { constants, copyFile, mkdir, open, rm, stat } from 'node:fs/promises'
import path from 'node:path'

function requirePath(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${field} est requis.`)
  }
}

async function digestFile(filePath) {
  const hash = createHash('sha256')
  const handle = await open(filePath, 'r')
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk)
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

async function inspectFile(filePath, unavailableMessage) {
  try {
    const details = await stat(filePath)
    if (!details.isFile()) throw new Error(unavailableMessage)
    return details
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' || error?.message === unavailableMessage) {
      throw new Error(unavailableMessage)
    }
    throw error
  }
}

function requireStorageReference({ storageKey, sha256, byteSize }) {
  if (typeof storageKey !== 'string' || !/^[a-f0-9]{64}$/.test(storageKey)) {
    throw new Error('storageKey doit être un SHA-256 hexadécimal minuscule.')
  }
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('sha256 doit être un SHA-256 hexadécimal minuscule.')
  }
  if (!Number.isSafeInteger(byteSize) || byteSize < 1) {
    throw new Error('byteSize doit être un entier positif.')
  }
}

export function createArtifactStore({ storageRoot, createId = randomUUID } = {}) {
  requirePath(storageRoot, 'storageRoot')
  return Object.freeze({
    async remove({ storageKey }) {
      if (typeof storageKey !== 'string' || !/^[a-f0-9]{64}$/.test(storageKey)) {
        throw new Error('storageKey doit être un SHA-256 hexadécimal minuscule.')
      }
      await rm(path.join(storageRoot, storageKey), { force: true })
    },

    async openVerifiedReadStream(reference) {
      requireStorageReference(reference)
      const artifactPath = path.join(storageRoot, reference.storageKey)
      const details = await inspectFile(artifactPath, 'Artefact distribué inaccessible.')
      const actualSha256 = await digestFile(artifactPath)
      if (details.size !== reference.byteSize || actualSha256 !== reference.sha256) {
        throw new Error('La taille ou hash de l’artefact distribué ne correspond pas aux métadonnées autorisées.')
      }
      return Object.freeze({ byteSize: details.size, stream: createReadStream(artifactPath) })
    },

    async importFile({ sourcePath }) {
      requirePath(sourcePath, 'sourcePath')
      await inspectFile(sourcePath, 'Source d’artefact inaccessible.')
      await mkdir(storageRoot, { recursive: true, mode: 0o700 })

      const temporaryPath = path.join(storageRoot, `.incoming-${createId()}`)
      try {
        await copyFile(sourcePath, temporaryPath, constants.COPYFILE_EXCL)
        const temporaryDetails = await inspectFile(temporaryPath, 'Copie temporaire d’artefact inaccessible.')
        const sha256 = await digestFile(temporaryPath)
        const storageKey = sha256
        const targetPath = path.join(storageRoot, storageKey)
        let alreadyPresent = false

        try {
          await copyFile(temporaryPath, targetPath, constants.COPYFILE_EXCL)
        } catch (error) {
          if (error?.code !== 'EEXIST') throw error
          const existingDetails = await inspectFile(targetPath, 'Artefact existant inaccessible.')
          const existingSha256 = await digestFile(targetPath)
          if (existingDetails.size !== temporaryDetails.size || existingSha256 !== sha256) {
            throw new Error('Collision ou corruption du stockage immuable.')
          }
          alreadyPresent = true
        }

        return Object.freeze({
          sha256,
          byteSize: temporaryDetails.size,
          storageKey,
          alreadyPresent,
        })
      } finally {
        await rm(temporaryPath, { force: true })
      }
    },
  })
}
