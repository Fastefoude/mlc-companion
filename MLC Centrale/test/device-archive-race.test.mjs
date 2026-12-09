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

function series(...values) {
  let index = 0
  return () => values[Math.min(index++, values.length - 1)]
}

function makeRepositories({
  device = { id: deviceId, archivedAt: null },
  active = { pending: 0, inProgress: 0, total: 0 },
  archiveOutcome = {
    found: true,
    archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
    cancelled: [],
    pendingCancelled: 0,
    inProgressAborted: 0,
  },
  revokeKnown = true,
} = {}) {
  const calls = []
  const audits = []
  const act = typeof active === 'function' ? active : () => active
  const outcome = typeof archiveOutcome === 'function' ? archiveOutcome : () => archiveOutcome
  const dev = typeof device === 'function' ? device : () => device

  const deviceRepository = {
    findById: async (id) => { calls.push(['findById', id]); return dev() },
    // L'archivage n'est plus une écriture séparée : il est composé dans la
    // transaction d'annulation. Toute utilisation directe est une régression.
    archive: async (id) => { calls.push(['archive-legacy', id]); throw new Error('archive séparée interdite') },
  }
  const operationRepository = {
    countActiveForDevice: async ({ deviceId: id }) => { calls.push(['countActive', id]); return act() },
    stopAllForDevice: async (input) => { calls.push(['stopAll-legacy', input]); throw new Error('arrêt séparé interdit sur archivage') },
    archiveDeviceWithOperationCancellation: async (input) => { calls.push(['archiveDevice', input]); return outcome() },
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

const cancellable = (id, previousState = 'queued') => ({ id, previousState })

test('course d’archivage : une opération créée après le pré-comptage est annulée atomiquement et journalisée', async () => {
  // Pré-comptage à zéro (l'opération n'existe pas encore), puis l'opération
  // apparaît avant l'archivage : elle doit être annulée DANS la transaction
  // d'archivage, avec un audit par opération.
  const repos = makeRepositories({
    active: { pending: 0, inProgress: 0, total: 0 },
    archiveOutcome: {
      found: true,
      archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
      cancelled: [cancellable('op-newcomer')],
      pendingCancelled: 1,
      inProgressAborted: 0,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 200)
  })

  const archiveCall = repos.calls.find(([name]) => name === 'archiveDevice')
  assert.ok(archiveCall, 'l’archivage doit passer par la transaction atomique')
  assert.deepEqual(archiveCall[1], { deviceId, reason: 'device-archived' })
  assert.equal(repos.calls.some(([name]) => name === 'archive-legacy'), false,
    'aucune écriture d’archivage séparée hors transaction')
  assert.equal(repos.calls.some(([name]) => name === 'stopAll-legacy'), false,
    'aucun arrêt séparé hors transaction')

  const cancellations = repos.audits.filter((entry) => entry.action === 'device.operation.cancelled')
  assert.deepEqual(cancellations.map((entry) => entry.objectId), ['op-newcomer'])
  assert.ok(cancellations.every((entry) => entry.metadataRedacted.reason === 'device-archived'))
  assert.ok(cancellations.every((entry) => entry.result === 'success'))
  assert.ok(cancellations.every((entry) => entry.objectType === 'operation'))

  const archiveAudit = repos.audits.find((entry) => entry.action === 'device.archive')
  assert.ok(archiveAudit, 'l’archivage reste journalisé')
  assert.equal(archiveAudit.metadataRedacted.operationsCancelled, 1)
})

test('course d’archivage sans confirmation préalable : le nouvel arrivant est annulé et audité', async () => {
  // Sans confirmation (le pré-comptage ne voyait rien), l'archivage doit
  // malgré tout garantir qu'aucune opération active ne subsiste.
  const repos = makeRepositories({
    active: { pending: 0, inProgress: 0, total: 0 },
    archiveOutcome: {
      found: true,
      archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
      cancelled: [cancellable('op-late', 'installing')],
      pendingCancelled: 0,
      inProgressAborted: 1,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 200)
  })
  const cancellations = repos.audits.filter((entry) => entry.action === 'device.operation.cancelled')
  assert.deepEqual(cancellations.map((entry) => entry.objectId), ['op-late'])
  assert.equal(cancellations[0].metadataRedacted.previousState, 'installing')
})

test('archivage : révocation puis transaction atomique, audits par opération', async () => {
  const repos = makeRepositories({
    active: { pending: 1, inProgress: 1, total: 2 },
    archiveOutcome: {
      found: true,
      archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
      cancelled: [cancellable('op-queued', 'queued'), cancellable('op-running', 'installing')],
      pendingCancelled: 1,
      inProgressAborted: 1,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 200)
  })

  const order = repos.calls.map(([name]) => name)
  assert.ok(order.indexOf('revoke') !== -1 && order.indexOf('revoke') < order.indexOf('archiveDevice'),
    'révocation avant archivage')

  const cancellations = repos.audits.filter((entry) => entry.action === 'device.operation.cancelled')
  assert.deepEqual(cancellations.map((entry) => entry.objectId), ['op-queued', 'op-running'])
  assert.ok(cancellations.every((entry) => entry.metadataRedacted.reason === 'device-archived'))
  assert.equal(repos.audits.find((entry) => entry.action === 'device.archive').metadataRedacted.operationsCancelled, 2)
})

test('archivage sans confirmation : refus 409 sans aucune mutation ni audit quand des opérations sont actives', async () => {
  const repos = makeRepositories({
    active: { pending: 1, inProgress: 0, total: 1 },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), { error: 'confirmation_requise', operations: 1, pending: 1, inProgress: 0 })
  })
  assert.equal(repos.calls.some(([name]) => name === 'archiveDevice'), false)
  assert.equal(repos.calls.some(([name]) => name === 'stopAll-legacy'), false)
  assert.equal(repos.calls.some(([name]) => name === 'revoke'), false)
  assert.equal(repos.audits.length, 0)
})

test('appareil disparu dans la transaction d’archivage : 404 sans audit d’archivage', async () => {
  const repos = makeRepositories({
    archiveOutcome: { found: false, archivedDevice: null, cancelled: [], pendingCancelled: 0, inProgressAborted: 0 },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { error: 'appareil_introuvable' })
  })
  assert.equal(repos.audits.some((entry) => entry.action === 'device.archive'), false)
  assert.equal(repos.audits.some((entry) => entry.action === 'device.operation.cancelled'), false)
})

test('archivage sans opération : succès, aucun audit d’annulation', async () => {
  const repos = makeRepositories({
    active: { pending: 0, inProgress: 0, total: 0 },
    archiveOutcome: {
      found: true,
      archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
      cancelled: [],
      pendingCancelled: 0,
      inProgressAborted: 0,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.archivedAt instanceof Date, false)
  })
  const archiveAudit = repos.audits.find((entry) => entry.action === 'device.archive')
  assert.equal(archiveAudit.metadataRedacted.operationsCancelled, 0)
  assert.equal(repos.audits.filter((entry) => entry.action === 'device.operation.cancelled').length, 0)
})

test('transaction d’archivage indisponible : 503 et aucun audit', async () => {
  const repos = makeRepositories()
  repos.operationRepository.archiveDeviceWithOperationCancellation = async () => { throw new Error('base indisponible') }
  await withServer(makeServer(repos), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'appareils_indisponibles' })
  })
  assert.equal(repos.audits.length, 0)
})

test('sérialisation : la course ne dépend pas d’un second comptage côté route', async () => {
  // Le pré-comptage ne sert qu'à la confirmation ; il ne conditionne jamais
  // l'arrêt. La transaction d'archivage est appelée même quand il vaut zéro,
  // et une seule fois.
  const repos = makeRepositories({
    active: series(
      { pending: 0, inProgress: 0, total: 0 },
      { pending: 0, inProgress: 0, total: 0 },
    ),
    archiveOutcome: {
      found: true,
      archivedDevice: { id: deviceId, archivedAt: new Date('2026-12-09T00:00:00.000Z') },
      cancelled: [cancellable('op-race')],
      pendingCancelled: 1,
      inProgressAborted: 0,
    },
  })
  await withServer(makeServer(repos), async (baseUrl) => {
    const first = await fetch(`${baseUrl}/api/devices/${deviceId}/archive?confirm=1`, {
      method: 'POST', headers: { Cookie: cookie },
    })
    assert.equal(first.status, 200)
  })
  assert.equal(repos.calls.filter(([name]) => name === 'archiveDevice').length, 1)
  assert.equal(repos.calls.filter(([name]) => name === 'countActive').length, 1)
  assert.equal(repos.audits.filter((entry) => entry.action === 'device.operation.cancelled').length, 1)
})
