import test from 'node:test'
import assert from 'node:assert/strict'
import { createPostgresDatabase } from '../src/postgres-database.mjs'

test('ping utilise la connexion PostgreSQL configurée puis la ferme', async () => {
  const calls = []
  const client = {
    async connect() {
      calls.push('connect')
    },
    async query(sql) {
      calls.push(sql)
      return { rows: [{ ready: 1 }] }
    },
    async end() {
      calls.push('end')
    },
  }

  const database = createPostgresDatabase({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient(options) {
      calls.push(options.connectionString)
      return client
    },
  })

  assert.equal(await database.ping(), true)
  assert.deepEqual(calls, [
    'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    'connect',
    'SELECT 1 AS ready',
    'end',
  ])
})

test('ping ferme le client et propage une erreur PostgreSQL', async () => {
  const unavailable = new Error('connexion indisponible')
  let closed = false

  const database = createPostgresDatabase({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient() {
      return {
        async connect() {
          throw unavailable
        },
        async end() {
          closed = true
        },
      }
    },
  })

  await assert.rejects(database.ping(), unavailable)
  assert.equal(closed, true)
})
