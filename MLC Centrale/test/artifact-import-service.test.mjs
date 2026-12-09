import test from 'node:test'
import assert from 'node:assert/strict'
import { createArtifactImportService } from '../src/artifact-import-service.mjs'

test('importe un fichier puis persiste ses métadonnées avec le hash et la taille réellement calculés', async () => {
  const stored = []
  const registered = []
  const service = createArtifactImportService({
    artifactStore: {
      importFile: async (input) => {
        stored.push(input)
        return { sha256: 'a'.repeat(64), byteSize: 1234, storageKey: 'a'.repeat(64), alreadyPresent: false }
      },
    },
    artifactRepository: { register: async (input) => { registered.push(input); return input } },
    createId: () => '11111111-1111-4111-8111-111111111111',
  })

  const result = await service.importArtifact({
    sourcePath: 'C:/staging/companion.tar.gz',
    kind: 'companion-runtime', version: '4.0.0',
    sourceUriOrProvenance: 'import local contrôlé', validationState: 'validated',
  })

  assert.deepEqual(stored, [{ sourcePath: 'C:/staging/companion.tar.gz' }])
  assert.deepEqual(registered, [{
    id: '11111111-1111-4111-8111-111111111111', kind: 'companion-runtime', version: '4.0.0',
    sha256: 'a'.repeat(64), byteSize: 1234, storageKey: 'a'.repeat(64),
    sourceUriOrProvenance: 'import local contrôlé', validationState: 'validated',
  }])
  assert.deepEqual(result, registered[0])
})

test('supprime la copie nouvelle si l enregistrement des métadonnées échoue', async () => {
  const removed = []
  const service = createArtifactImportService({
    artifactStore: {
      importFile: async () => ({ sha256: 'b'.repeat(64), byteSize: 1, storageKey: 'b'.repeat(64), alreadyPresent: false }),
      remove: async (input) => removed.push(input),
    },
    artifactRepository: { register: async () => { throw new Error('PostgreSQL indisponible') } },
    createId: () => '22222222-2222-4222-8222-222222222222',
  })

  await assert.rejects(
    service.importArtifact({
      sourcePath: 'C:/staging/companion.tar.gz', kind: 'companion-runtime', version: '4.0.0',
      sourceUriOrProvenance: 'import local contrôlé', validationState: 'validated',
    }),
    /PostgreSQL indisponible/,
  )
  assert.deepEqual(removed, [{ storageKey: 'b'.repeat(64) }])
})

