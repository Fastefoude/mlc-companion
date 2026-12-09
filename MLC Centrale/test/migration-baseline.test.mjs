import test from 'node:test'
import assert from 'node:assert/strict'
import { baselineMigration } from '../src/migration-runner.mjs'

function createBaselineClient({ relationExists = true } = {}) {
  const recorded = new Set()
  const calls = []
  let closed = false

  return {
    calls,
    get closed() {
      return closed
    },
    client: {
      async connect() {},
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        if (sql.startsWith('SELECT name FROM schema_migrations')) {
          return { rowCount: recorded.has(parameters[0]) ? 1 : 0, rows: [] }
        }
        if (sql.startsWith('SELECT to_regclass')) {
          return { rowCount: 1, rows: [{ exists: relationExists }] }
        }
        if (sql.startsWith('INSERT INTO schema_migrations')) {
          recorded.add(parameters[0])
          return { rowCount: 1, rows: [] }
        }
        return { rowCount: 0, rows: [] }
      },
      async end() {
        closed = true
      },
    },
  }
}

test('baselineMigration enregistre une migration déjà présente seulement après vérification du schéma', async () => {
  const fake = createBaselineClient()

  const result = await baselineMigration({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    name: '001_initial_schema.sql',
    requiredRelations: ['devices', 'artifacts'],
    createClient() {
      return fake.client
    },
  })

  assert.deepEqual(result, { baselined: '001_initial_schema.sql', skipped: false })
  assert.equal(fake.calls.filter(({ sql }) => sql.startsWith('SELECT to_regclass')).length, 2)
  assert.equal(fake.closed, true)
})

test('baselineMigration refuse d’enregistrer une migration si le schéma attendu est incomplet', async () => {
  const fake = createBaselineClient({ relationExists: false })

  await assert.rejects(
    baselineMigration({
      databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      name: '001_initial_schema.sql',
      requiredRelations: ['devices'],
      createClient() {
        return fake.client
      },
    }),
    /devices/,
  )

  assert.ok(fake.calls.some(({ sql }) => sql === 'ROLLBACK'))
  assert.equal(fake.closed, true)
})
