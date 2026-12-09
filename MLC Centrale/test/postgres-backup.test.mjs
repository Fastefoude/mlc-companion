import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createPostgresBackup } from '../src/postgres-backup.mjs'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

test('crée un dump PostgreSQL jetable et retourne seulement ses métadonnées d’intégrité', async () => {
  const dump = Buffer.from('PGDMP fixture jetable', 'utf8')
  const calls = []
  const backup = createPostgresBackup({
    dumpDatabase: async (input) => {
      calls.push(input)
      return dump
    },
  })

  const result = await backup.create({ databaseName: 'mlc_backup_smoke_abc123' })

  assert.deepEqual(calls, [{ databaseName: 'mlc_backup_smoke_abc123' }])
  assert.deepEqual(result, { dump, sha256: sha256(dump), byteSize: dump.byteLength })
})

test('refuse un nom de base ou un dump invalide avant publication', async () => {
  let called = false
  const backup = createPostgresBackup({
    dumpDatabase: async () => {
      called = true
      return Buffer.alloc(0)
    },
  })

  await assert.rejects(() => backup.create({ databaseName: 'bad-name;drop' }), /nom de base/i)
  assert.equal(called, false)
  await assert.rejects(() => backup.create({ databaseName: 'mlc_backup_smoke_ok' }), /dump PostgreSQL/i)
})
