import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const cookie = 'mlc_operator_session=admin-token'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function administratorSessionStore() {
  return { validate: (token) => token === 'admin-token' ? { valid: true, login: 'operator', role: 'administrator' } : { valid: false } }
}

test('POST /api/devices crée un appareil idempotent et audité sans exposer de détail interne', async () => {
  const created = []
  const audits = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: administratorSessionStore(),
    deviceRepository: {
      create: async (input) => {
        created.push(input)
        return { id: input.id, devicePublicId: input.devicePublicId, displayName: input.displayName, enrollmentState: 'pending', groupId: null, reportedVersions: {} }
      },
    },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => deviceId,
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Idempotency-Key': 'create-device-001', 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Pi salle A', devicePublicId: 'mlc-pi-001' }),
    })
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), {
      id: deviceId, devicePublicId: 'mlc-pi-001', displayName: 'Pi salle A', enrollmentState: 'pending', groupId: null, reportedVersions: {},
    })
  })

  assert.deepEqual(created, [{
    id: deviceId, devicePublicId: 'mlc-pi-001', displayName: 'Pi salle A', enrollmentState: 'pending', groupId: null, reportedVersions: {}, idempotencyKey: 'create-device-001', requestedBy: 'operator',
  }])
  assert.equal(audits.length, 1)
  assert.deepEqual(audits[0].metadataRedacted, { devicePublicId: 'mlc-pi-001', enrollmentState: 'pending' })
})

test('GET /admin et ses actifs ont les en-têtes durcis, no-store, et refusent les chemins non listés', async () => {
  const server = createHealthServer({ database: { ping: async () => true } })

  await withServer(server, async (baseUrl) => {
    const page = await fetch(`${baseUrl}/admin`)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type'), /^text\/html/)
    assert.equal(page.headers.get('cache-control'), 'no-store')
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/)
    assert.match(await page.text(), /MLC Centrale/)

    const asset = await fetch(`${baseUrl}/admin/app.js`)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('content-type'), /^text\/javascript/)
    assert.equal(asset.headers.get('cache-control'), 'no-store')

    const traversal = await fetch(`${baseUrl}/admin/%2e%2e/http-server.mjs`)
    assert.equal(traversal.status, 404)
  })
})
