import test from 'node:test'
import assert from 'node:assert/strict'
import { createBackupArtifactInventory } from '../src/backup-artifact-inventory.mjs'

test('liste les artefacts réellement référencés par opérations ou campagnes', async () => {
  const calls = []
  const client = {
    async connect() { calls.push('connect') },
    async query(sql) {
      calls.push(sql)
      return {
        rows: [{
          id: '59b6a3d0-983f-45b7-9d25-7c2602e7b371',
          storage_key: 'a'.repeat(64),
          sha256: 'a'.repeat(64),
          byte_size: '17',
        }],
      }
    },
    async end() { calls.push('end') },
  }
  const inventory = createBackupArtifactInventory({
    databaseUrl: 'postgresql://ignored',
    createClient: () => client,
  })

  const result = await inventory.listReferencedArtifacts()

  assert.deepEqual(result, [{
    artifactId: '59b6a3d0-983f-45b7-9d25-7c2602e7b371',
    storageKey: 'a'.repeat(64),
    sha256: 'a'.repeat(64),
    byteSize: 17,
  }])
  assert.equal(calls[0], 'connect')
  assert.match(calls[1], /operations/i)
  assert.match(calls[1], /campaigns/i)
  assert.equal(calls.at(-1), 'end')
})

test('refuse une métadonnée d’artefact incohérente et ferme le client', async () => {
  let ended = false
  const inventory = createBackupArtifactInventory({
    databaseUrl: 'postgresql://ignored',
    createClient: () => ({
      async connect() {},
      async query() {
        return { rows: [{ id: 'not-a-uuid', storage_key: 'a'.repeat(64), sha256: 'a'.repeat(64), byte_size: '17' }] }
      },
      async end() { ended = true },
    }),
  })

  await assert.rejects(() => inventory.listReferencedArtifacts(), /id d’artefact/i)
  assert.equal(ended, true)
})
