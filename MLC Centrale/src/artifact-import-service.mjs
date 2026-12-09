import { randomUUID } from 'node:crypto'

function requireBoundedString(value, field, maximum) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function normalizeRequest(input) {
  requireBoundedString(input.sourcePath, 'sourcePath', 4_096)
  requireBoundedString(input.kind, 'kind', 96)
  requireBoundedString(input.version, 'version', 160)
  requireBoundedString(input.sourceUriOrProvenance, 'sourceUriOrProvenance', 1_000)
  requireBoundedString(input.validationState, 'validationState', 64)
  return input
}

export function createArtifactImportService({ artifactStore, artifactRepository, createId = randomUUID } = {}) {
  if (!artifactStore?.importFile || !artifactRepository?.register) {
    throw new Error('Stockage et repository d’artefacts requis.')
  }

  return Object.freeze({
    async importArtifact(input) {
      const request = normalizeRequest(input)
      const stored = await artifactStore.importFile({ sourcePath: request.sourcePath })
      try {
        return await artifactRepository.register({
          id: createId(),
          kind: request.kind,
          version: request.version,
          sha256: stored.sha256,
          byteSize: stored.byteSize,
          storageKey: stored.storageKey,
          sourceUriOrProvenance: request.sourceUriOrProvenance,
          validationState: request.validationState,
        })
      } catch (error) {
        if (!stored.alreadyPresent && artifactStore.remove) {
          await artifactStore.remove({ storageKey: stored.storageKey })
        }
        throw error
      }
    },
  })
}
