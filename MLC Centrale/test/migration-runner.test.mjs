import test from 'node:test'
import assert from 'node:assert/strict'
import { runMigrations } from '../src/migration-runner.mjs'

function createFakeClient({ failOnMigration = false } = {}) {
  const applied = new Set()
  const calls = []
  let closed = false

  return {
    applied,
    calls,
    get closed() {
      return closed
    },
    client: {
      async connect() {
        calls.push('connect')
      },
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })

        if (sql.startsWith('SELECT name FROM schema_migrations')) {
          return { rowCount: applied.has(parameters[0]) ? 1 : 0, rows: [] }
        }
        if (sql.startsWith('INSERT INTO schema_migrations')) {
          applied.add(parameters[0])
          return { rowCount: 1, rows: [] }
        }
        if (failOnMigration && sql === 'CREATE TABLE test_table ();') {
          throw new Error('migration invalide')
        }
        return { rowCount: 0, rows: [] }
      },
      async end() {
        closed = true
      },
    },
  }
}

const migrations = [{ name: '001_test.sql', sql: 'CREATE TABLE test_table ();' }]

test('runMigrations applique une migration absente puis la saute à l’exécution suivante', async () => {
  const fake = createFakeClient()

  const first = await runMigrations({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    migrations,
    createClient() {
      return fake.client
    },
  })
  const second = await runMigrations({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    migrations,
    createClient() {
      return fake.client
    },
  })

  assert.deepEqual(first, { applied: ['001_test.sql'], skipped: [] })
  assert.deepEqual(second, { applied: [], skipped: ['001_test.sql'] })
  assert.equal(fake.calls.filter(({ sql }) => sql === 'CREATE TABLE test_table ();').length, 1)
  assert.equal(fake.closed, true)
})

test('runMigrations annule la transaction si une migration échoue', async () => {
  const fake = createFakeClient({ failOnMigration: true })

  await assert.rejects(
    runMigrations({
      databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      migrations,
      createClient() {
        return fake.client
      },
    }),
    /migration invalide/,
  )

  assert.ok(fake.calls.some(({ sql }) => sql === 'BEGIN'))
  assert.ok(fake.calls.some(({ sql }) => sql === 'ROLLBACK'))
  assert.equal(fake.closed, true)
})
