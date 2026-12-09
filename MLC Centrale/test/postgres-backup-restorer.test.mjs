import assert from 'node:assert/strict'
import test from 'node:test'
import { createPostgresBackupRestorer } from '../src/postgres-backup-restorer.mjs'

test('restaure un dump uniquement vers une base staging bornée', async () => {
  const calls = []
  const restorer = createPostgresBackupRestorer({
    restoreDatabase: async (request) => calls.push(request),
  })
  const dump = Buffer.from('PGDMP-restore-smoke', 'utf8')

  await restorer.restore({ databaseName: 'mlc_backup_restore_stage_abcdefgh', dump })

  assert.deepEqual(calls, [{ databaseName: 'mlc_backup_restore_stage_abcdefgh', dump }])
})

test('refuse une cible SQL non bornée ou un dump invalide avant restauration', async () => {
  let called = false
  const restorer = createPostgresBackupRestorer({
    restoreDatabase: async () => { called = true },
  })

  await assert.rejects(() => restorer.restore({ databaseName: 'mlc_central', dump: Buffer.from('x') }), /staging/i)
  await assert.rejects(() => restorer.restore({ databaseName: 'mlc_backup_restore_stage;drop', dump: Buffer.from('x') }), /base/i)
  await assert.rejects(() => restorer.restore({ databaseName: 'mlc_backup_restore_stage_abcdefgh', dump: Buffer.alloc(0) }), /dump/i)
  assert.equal(called, false)
})
