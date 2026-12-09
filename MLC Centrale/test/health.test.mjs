import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

async function withServer(database, assertion) {
  const server = createHealthServer({ database })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()

  try {
    await assertion(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('GET /healthz retourne 200 lorsque PostgreSQL est disponible', async () => {
  await withServer({ ping: async () => true }, async (origin) => {
    const response = await fetch(`${origin}/healthz`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok', database: 'ready' })
  })
})

test('GET /healthz retourne 503 lorsque PostgreSQL est indisponible', async () => {
  await withServer({ ping: async () => false }, async (origin) => {
    const response = await fetch(`${origin}/healthz`)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { status: 'degraded', database: 'unavailable' })
  })
})

test('les autres routes retournent 404', async () => {
  await withServer({ ping: async () => true }, async (origin) => {
    const response = await fetch(`${origin}/not-found`)
    assert.equal(response.status, 404)
  })
})
