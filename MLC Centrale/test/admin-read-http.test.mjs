import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function adminSessionStore() {
  return { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) }
}

test('un administrateur lit les appareils, leur détail, les opérations et les invitations sans secret', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: adminSessionStore(),
    deviceRepository: {
      list: async (input) => {
        calls.push(['devices', input])
        return {
          items: [{
            id: deviceId, devicePublicId: 'mlc-pi-001', displayName: 'Pi salle A',
            enrollmentState: 'pending', lastSeenAt: null, reportedVersions: { servercom: '4.0.0' },
          }],
          page: { limit: 25, offset: 0, total: 1 },
        }
      },
      findById: async (id) => ({
        id, devicePublicId: 'mlc-pi-001', displayName: 'Pi salle A', enrollmentState: 'pending',
        lastSeenAt: null, reportedVersions: { servercom: '4.0.0' }, groupId: null,
      }),
    },
    operationRepository: {
      list: async (input) => {
        calls.push(['operations', input])
        return { items: [{ id: '22222222-2222-4222-8222-222222222222', deviceId, state: 'queued', action: 'install-release' }], page: { limit: 25, offset: 0, total: 1 } }
      },
    },
    enrollmentRepository: {
      listInvitations: async (id) => {
        calls.push(['invitations', id])
        return [{ id: '33333333-3333-4333-8333-333333333333', deviceId: id, expiresAt: '2030-01-01T00:15:00.000Z', consumedAt: null, revokedAt: null, createdAt: '2030-01-01T00:00:00.000Z' }]
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const headers = { Cookie: 'mlc_operator_session=session-admin' }
    const devices = await fetch(`${baseUrl}/api/devices?limit=25&offset=0`, { headers })
    assert.equal(devices.status, 200)
    assert.deepEqual(await devices.json(), {
      items: [{
        id: deviceId, devicePublicId: 'mlc-pi-001', displayName: 'Pi salle A', enrollmentState: 'pending',
        lastSeenAt: null, reportedVersions: { servercom: '4.0.0' },
      }],
      page: { limit: 25, offset: 0, total: 1 },
    })

    const detail = await fetch(`${baseUrl}/api/devices/${deviceId}`, { headers })
    assert.equal(detail.status, 200)
    assert.equal((await detail.json()).id, deviceId)

    const operations = await fetch(`${baseUrl}/api/operations?deviceId=${deviceId}&state=queued`, { headers })
    assert.equal(operations.status, 200)
    assert.equal((await operations.json()).items[0].state, 'queued')

    const invitations = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-invitations`, { headers })
    assert.equal(invitations.status, 200)
    const invitationText = await invitations.text()
    assert.doesNotMatch(invitationText, /bootstrap|token/i)
    assert.match(invitationText, /expiresAt/)
  })

  assert.deepEqual(calls, [
    ['devices', { limit: 25, offset: 0, includeArchived: false }],
    ['operations', { deviceId, state: 'queued', limit: 25, offset: 0 }],
    ['invitations', deviceId],
  ])
})

test('les lectures administratives refusent une session absente, un rôle insuffisant et une pagination hors borne', async () => {
  let calls = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: (token) => token === 'reader' ? { valid: true, login: 'reader', role: 'reader' } : { valid: false } },
    deviceRepository: { list: async () => { calls += 1; return { items: [], page: { limit: 25, offset: 0, total: 0 } } } },
  })

  await withServer(server, async (baseUrl) => {
    const absent = await fetch(`${baseUrl}/api/devices`)
    assert.equal(absent.status, 401)
    assert.deepEqual(await absent.json(), { error: 'session_invalide' })

    const forbidden = await fetch(`${baseUrl}/api/devices`, { headers: { Cookie: 'mlc_operator_session=reader' } })
    assert.equal(forbidden.status, 403)
    assert.deepEqual(await forbidden.json(), { error: 'acces_refuse' })

    const invalid = await fetch(`${baseUrl}/api/devices?limit=999&offset=-1`, { headers: { Cookie: 'mlc_operator_session=reader' } })
    assert.equal(invalid.status, 403)
  })
  assert.equal(calls, 0)
})
