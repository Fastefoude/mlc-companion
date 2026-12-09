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

function adminSessionStore() {
  return { validate: (token) => token === 'admin-token' ? { valid: true, login: 'operator', role: 'administrator' } : { valid: false } }
}

// Renvoie les valeurs dans l'ordre des appels, puis répète la dernière.
function series(...values) {
  let index = 0
  return () => values[Math.min(index++, values.length - 1)]
}

function makeRepositories({
  references = { found: true, operations: 1, campaignTargets: 0 },
  active = { pending: 1, inProgress: 0, total: 1 },
  stopped = { cancelled: [{ id: 'op-1', previousState: 'queued' }], pendingCancelled: 1, inProgressAborted: 0, deleted: 1 },
  archiveOutcome = null,
  removeResult = { removed: true, reason: null, blocking: { operations: 0, campaignTargets: 0 } },
  device = { id: deviceId, archivedAt: null },
  archivedDevice = { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
  revokeKnown = true,
} = {}) {
  const calls = []
  const audits = []
  const refs = typeof references === 'function' ? references : () => references
  const act = typeof active === 'function' ? active : () => active
  const stop = typeof stopped === 'function' ? stopped : () => stopped
  const rem = typeof removeResult === 'function' ? removeResult : () => removeResult
  const dev = typeof device === 'function' ? device : () => device
  const archive = typeof archiveOutcome === 'function'
    ? archiveOutcome
    : () => archiveOutcome ?? {
      found: true,
      archivedDevice,
      cancelled: typeof stopped === 'function' ? [] : stopped.cancelled,
      pendingCancelled: 0,
      inProgressAborted: 0,
    }

  const deviceRepository = {
    countReferences: async (id) => { calls.push(['countReferences', id]); return refs() },
    remove: async (id) => { calls.push(['remove', id]); return rem() },
    findById: async (id) => { calls.push(['findById', id]); return dev() },
    archive: async (id) => { calls.push(['archive-legacy', id]); return archivedDevice },
  }
  const operationRepository = {
    countActiveForDevice: async ({ deviceId: id }) => { calls.push(['countActive', id]); return act() },
    stopAllForDevice: async (input) => { calls.push(['stopAll', input]); return stop() },
    archiveDeviceWithOperationCancellation: async (input) => { calls.push(['archiveDevice', input]); return archive() },
  }
  const enrollmentRepository = {
    revokeDeviceEnrollment: async (input) => { calls.push(['revoke', input]); return revokeKnown },
  }
  const auditLog = { append: async (entry) => audits.push(entry) }

  return { calls, audits, deviceRepository, operationRepository, enrollmentRepository, auditLog }
}

function makeServer(repos) {
  return createHealthServer({
    database: { ping: async () => true },
    sessionStore: adminSessionStore(),
    deviceRepository: repos.deviceRepository,
    operationRepository: repos.operationRepository,
    enrollmentRepository: repos.enrollmentRepository,
    auditLog: repos.auditLog,
    createId: () => '99999999-9999-4999-8999-999999999999',
  })
}

test('suppression avec opérations : refuse sans confirmation en listant le compte, sans rien changer', async () => {
  const repos = makeRepositories({
    references: { found: true, operations: 2, campaignTargets: 0 },
    active: { pending: 1, inProgress: 1, total: 2 },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), {
      error: 'confirmation_requise', operations: 2, pending: 1, inProgress: 1,
    })
  })
  assert.equal(repos.calls.some(([name]) => name === 'stopAll'), false, 'rien ne doit être annulé sans confirmation')
  assert.equal(repos.calls.some(([name]) => name === 'remove'), false, 'l’appareil ne doit pas être supprimé sans confirmation')
  assert.equal(repos.audits.length, 0)
})

test('suppression confirmée : arrête toutes les opérations, journalise chaque annulation, puis supprime', async () => {
  const repos = makeRepositories({
    references: { found: true, operations: 2, campaignTargets: 0 },
    active: { pending: 1, inProgress: 1, total: 2 },
    stopped: {
      cancelled: [
        { id: 'op-pending', previousState: 'queued' },
        { id: 'op-running', previousState: 'installing' },
      ],
      pendingCancelled: 1, inProgressAborted: 1, deleted: 2,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}?confirm=1`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(response.status, 204)
  })

  const stop = repos.calls.find(([name]) => name === 'stopAll')
  assert.deepEqual(stop[1], { deviceId, reason: 'device-deleted', deleteOperations: true })
  assert.ok(repos.calls.findIndex(([name]) => name === 'stopAll') < repos.calls.findIndex(([name]) => name === 'remove'),
    'les opérations sont arrêtées avant la suppression')

  const cancellations = repos.audits.filter((entry) => entry.action === 'device.operation.cancelled')
  assert.equal(cancellations.length, 2)
  assert.deepEqual(cancellations.map((entry) => entry.objectId), ['op-pending', 'op-running'])
  assert.ok(cancellations.every((entry) => entry.metadataRedacted.reason === 'device-deleted'))
  assert.ok(cancellations.every((entry) => entry.result === 'success'))

  const deletion = repos.audits.find((entry) => entry.action === 'device.delete')
  assert.ok(deletion)
  assert.equal(deletion.metadataRedacted.operationsCancelled, 2)
})

test('suppression sans opérations : suppression directe sans confirmation ni arrêt d’opération', async () => {
  const repos = makeRepositories({
    references: { found: true, operations: 0, campaignTargets: 0 },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(response.status, 204)
  })
  assert.equal(repos.calls.some(([name]) => name === 'countActive'), false, 'aucun comptage d’opérations inutile')
  assert.equal(repos.calls.some(([name]) => name === 'stopAll'), false)
  assert.ok(repos.calls.some(([name]) => name === 'remove'))
})

test('archivage : refuse sans confirmation puis arrête et archive dans une transaction atomique', async () => {
  const repos = makeRepositories({
    active: { pending: 0, inProgress: 1, total: 1 },
    archiveOutcome: {
      found: true,
      archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
      cancelled: [{ id: 'op-running', previousState: 'installing' }],
      pendingCancelled: 0,
      inProgressAborted: 1,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const refused = await fetch(`${baseUrl}/api/devices/${deviceId}/archive`, { method: 'POST', headers: { Cookie: cookie } })
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), { error: 'confirmation_requise', operations: 1, pending: 0, inProgress: 1 })
    assert.equal(repos.calls.some(([name]) => name === 'archiveDevice'), false)

    const confirmed = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, { method: 'POST', headers: { Cookie: cookie } })
    assert.equal(confirmed.status, 200)
  })

  const order = repos.calls.map(([name]) => name)
  const revokeIndex = order.indexOf('revoke')
  const archiveIndex = order.indexOf('archiveDevice')
  assert.ok(revokeIndex !== -1 && revokeIndex < archiveIndex,
    'révocation puis transaction d’arrêt + archivage')
  const archive = repos.calls.find(([name]) => name === 'archiveDevice')
  assert.deepEqual(archive[1], { deviceId, reason: 'device-archived' })
  assert.equal(repos.calls.some(([name]) => name === 'archive-legacy'), false,
    'plus d’écriture d’archivage hors transaction')
  assert.equal(repos.audits.filter((entry) => entry.action === 'device.operation.cancelled').length, 1)
})

test('course : une opération qui démarre pendant la confirmation est aussi arrêtée puis supprimée', async () => {
  const repos = makeRepositories({
    references: { found: true, operations: 1, campaignTargets: 0 },
    active: { pending: 1, inProgress: 0, total: 1 },
    stopped: {
      cancelled: [
        { id: 'op-initial', previousState: 'queued' },
        { id: 'op-newcomer', previousState: 'queued' },
      ],
      pendingCancelled: 2, inProgressAborted: 0, deleted: 2,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const refused = await fetch(`${baseUrl}/api/devices/${deviceId}`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(refused.status, 409)
    assert.equal((await refused.json()).operations, 1)
    const confirmed = await fetch(`${baseUrl}/api/devices/${deviceId}?confirm=1`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(confirmed.status, 204)
  })
  const cancellations = repos.audits.filter((entry) => entry.action === 'device.operation.cancelled')
  assert.deepEqual(cancellations.map((entry) => entry.objectId), ['op-initial', 'op-newcomer'])
})

test('idempotence : confirmer deux fois ne double rien et signale proprement l’appareil disparu', async () => {
  const repos = makeRepositories({
    references: { found: true, operations: 1, campaignTargets: 0 },
    active: { pending: 1, inProgress: 0, total: 1 },
    stopped: series(
      { cancelled: [{ id: 'op-1', previousState: 'queued' }], pendingCancelled: 1, inProgressAborted: 0, deleted: 1 },
      { cancelled: [], pendingCancelled: 0, inProgressAborted: 0, deleted: 0 },
    ),
    removeResult: series(
      { removed: true, reason: null, blocking: { operations: 0, campaignTargets: 0 } },
      { removed: false, reason: 'not_found', blocking: { operations: 0, campaignTargets: 0 } },
    ),
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const first = await fetch(`${baseUrl}/api/devices/${deviceId}?confirm=1`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(first.status, 204)
    const second = await fetch(`${baseUrl}/api/devices/${deviceId}?confirm=1`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(second.status, 404)
    assert.deepEqual(await second.json(), { error: 'appareil_introuvable' })
  })
  assert.equal(repos.audits.filter((entry) => entry.action === 'device.operation.cancelled').length, 1,
    'une seule annulation effective malgré deux confirmations')
  assert.equal(repos.audits.filter((entry) => entry.action === 'device.delete').length, 1)
})

test('appareil disparu entre le refus et la confirmation : erreur propre 404 sans arrêt', async () => {
  const repos = makeRepositories({
    references: series(
      { found: true, operations: 1, campaignTargets: 0 },
      { found: false, operations: 0, campaignTargets: 0 },
    ),
    active: { pending: 1, inProgress: 0, total: 1 },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const refused = await fetch(`${baseUrl}/api/devices/${deviceId}`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(refused.status, 409)
    const confirmed = await fetch(`${baseUrl}/api/devices/${deviceId}?confirm=1`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(confirmed.status, 404)
    assert.deepEqual(await confirmed.json(), { error: 'appareil_introuvable' })
  })
  assert.equal(repos.calls.some(([name]) => name === 'stopAll'), false)
  assert.equal(repos.calls.some(([name]) => name === 'remove'), false)
})

test('suppression refusée quand l’appareil est cible de campagne (comportement conservé)', async () => {
  const repos = makeRepositories({
    references: { found: true, operations: 0, campaignTargets: 3 },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}?confirm=1`, { method: 'DELETE', headers: { Cookie: cookie } })
    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), { error: 'appareil_avec_historique', operations: 0, campaignTargets: 3 })
  })
  assert.equal(repos.calls.some(([name]) => name === 'remove'), false)
})
