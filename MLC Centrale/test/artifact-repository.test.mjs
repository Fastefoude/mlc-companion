import test from 'node:test'
import assert from 'node:assert/strict'
import { createArtifactRepository } from '../src/artifact-repository.mjs'

const artifact = {
  id: '11111111-1111-4111-8111-111111111111',
  kind: 'companion-runtime',
  version: '4.0.0',
  sha256: 'a'.repeat(64),
  byteSize: 1234,
  sourceUriOrProvenance: 'import local contrôlé',
  validationState: 'validated',
  storageKey: 'a'.repeat(64),
}

function createFakeClient(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() { calls.push('connect') },
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        return results[index++] ?? { rows: [] }
      },
      async end() { calls.push('end') },
    },
  }
}

test('enregistre les métadonnées d un artefact immuable et relit l existant par SHA-256', async () => {
  const row = {
    id: artifact.id, kind: artifact.kind, version: artifact.version, sha256: artifact.sha256,
    byte_size: String(artifact.byteSize), source_uri_or_provenance: artifact.sourceUriOrProvenance,
    validation_state: artifact.validationState, storage_key: artifact.storageKey,
  }
  const fake = createFakeClient([{ rows: [row] }])
  const repository = createArtifactRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })

  const result = await repository.register(artifact)

  assert.deepEqual(result, artifact)
  assert.match(fake.calls[1].sql, /INSERT INTO artifacts/i)
  assert.match(fake.calls[1].sql, /ON CONFLICT \(sha256\) DO NOTHING/i)
  assert.deepEqual(fake.calls[1].parameters, [
    artifact.id, artifact.kind, artifact.version, artifact.sha256, artifact.byteSize,
    artifact.sourceUriOrProvenance, artifact.validationState, artifact.storageKey,
  ])
})

test('refuse un SHA-256 ou une taille invalide avant toute connexion', async () => {
  const repository = createArtifactRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.register({ ...artifact, sha256: 'invalide', byteSize: 0 }),
    /sha256 doit être/i,
  )
})
