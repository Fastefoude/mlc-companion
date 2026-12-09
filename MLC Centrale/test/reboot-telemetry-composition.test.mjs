import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'
import { createRebootDedicatedFlow } from '../src/reboot-dedicated-flow.mjs'
import { createRebootIntentRepository } from '../src/reboot-intent-repository.mjs'

// Composition réelle : serveur HTTP, flux dédié et repository PostgreSQL réel.
// Seules les frontières externes sont doublées : client pg transactionnel,
// authentificateur mTLS, persistance de rapport et journal d'audit.

const DEVICE = Object.freeze({
  id: '11111111-1111-4111-8111-111111111111',
  devicePublicId: 'mlc-agent-mtls-001',
})
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const OPERATION_ID = '33333333-3333-4333-8333-333333333333'
const NOW = new Date('2030-01-01T00:01:00.000Z')

function createTelemetryDatabaseDouble({ now = NOW, intents } = {}) {
  const state = { intents: structuredClone(intents), log: [], open: 0 }
  const findIntent = (intentId) => state.intents.find((intent) => intent.intentId === intentId)
  const client = {
    async connect() { state.open += 1 },
    async end() { state.open -= 1 },
    async query(sql, parameters = []) {
      state.log.push({ sql, parameters })
      const text = String(sql)
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] }
      if (text.includes('FROM reboot_intent_targets target') && text.includes("target.state = 'dispatched'")) {
        const [deviceId, , bootedAt] = parameters
        const bootedMs = Date.parse(bootedAt)
        // Le double n'applique la borne temporelle de dispatch que si la requête
        // réelle la porte : le contrôle négatif prouve ainsi que la requête de
        // production écarte une observation antérieure au dispatch, au lieu de
        // laisser le double masquer l'absence de borne.
        const boundedByDispatch = /target\.dispatched_at\s*<\s*\$3/.test(text)
        for (const intent of state.intents) {
          if (intent.state !== 'accepted') continue
          const confirmedMs = Date.parse(intent.confirmedAt)
          const expiresMs = Date.parse(intent.expiresAt)
          if (!(now.getTime() < expiresMs)) continue
          if (!(confirmedMs <= bootedMs && bootedMs < expiresMs)) continue
          const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && candidate.state === 'dispatched')
          if (!target) continue
          if (boundedByDispatch) {
            const dispatchedMs = Date.parse(target.dispatchedAt)
            if (!Number.isFinite(dispatchedMs) || !(dispatchedMs < bootedMs)) continue
          }
          return { rows: [{ intent_id: intent.intentId, device_id: target.deviceId, operation_id: target.operationId, pre_boot_id: target.preBootId }] }
        }
        return { rows: [] }
      }
      if (text.includes("SET state = 'confirmed'") && text.includes('observed_boot_id')) {
        const [intentId, deviceId, bootId] = parameters
        const target = findIntent(intentId)?.targets.find((candidate) => candidate.deviceId === deviceId)
        if (!target || target.state !== 'dispatched' || target.preBootId === bootId) return { rows: [] }
        target.state = 'confirmed'
        target.observedBootId = bootId
        return { rows: [] }
      }
      throw new Error(`requête non doublée: ${text}`)
    },
  }
  return { state, createClient: () => client }
}

function composition({ db, enabled = true, device = DEVICE } = {}) {
  const reports = []
  const repository = createRebootIntentRepository({
    databaseUrl: 'postgresql://local.test/mlc',
    createClient: db.createClient,
  })
  // Aucun port CSRF, transport ni privilégié n'est injecté : la télémétrie
  // authentifiée ne doit dépendre que du repository de corrélation.
  const rebootDedicatedFlow = createRebootDedicatedFlow({
    enabled,
    runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    clock: { now: () => NOW },
    intentRepository: repository,
  })
  const server = createHealthServer({
    database: { ping: async () => true },
    createId: () => '44444444-4444-4444-8444-444444444444',
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device }) },
    deviceReportRepository: { record: async (input) => { reports.push(input); return { id: input.id } } },
    auditLog: { append: async () => {} },
    rebootDedicatedFlow,
  })
  return { server, reports, repository, flow: rebootDedicatedFlow }
}

function reportWithBootId(bootId, collectedAt = '2030-01-01T00:00:30.000Z') {
  return {
    formatVersion: 1,
    collectedAt,
    host: 'mlc-pi-01',
    services: { companion: { status: 'running' } },
    health: { status: 'ok' },
    variables: { bootId },
    errors: [],
  }
}

async function invoke(server, { method = 'POST', url = '/api/agent/v1/mtls/status', headers = {}, body = '' } = {}) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, body: '' }
  await new Promise((resolve) => {
    const response = {
      writeHead(statusCode) { result.statusCode = statusCode },
      end(chunk = '') { result.body += chunk; resolve() },
    }
    server.emit('request', request, response)
  })
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}

function baseIntent(overrides = {}) {
  return [{
    intentId: INTENT_ID,
    state: 'accepted',
    confirmedAt: '2030-01-01T00:00:00.000Z',
    expiresAt: '2030-01-01T00:05:00.000Z',
    targets: [{
      deviceId: DEVICE.id,
      operationId: OPERATION_ID,
      preBootId: 'boot-before',
      state: 'dispatched',
      dispatchedAt: '2030-01-01T00:00:10.000Z',
      observedBootId: null,
    }],
    ...overrides,
  }]
}

test('la télémétrie mTLS authentifiée compose le flux et le repository réels jusqu\u2019à la confirmation corrélée', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent() })
  const { server, reports } = composition({ db })
  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reportWithBootId('boot-after')),
  })
  assert.equal(response.statusCode, 202)
  assert.equal(reports.length, 1)
  const target = db.state.intents[0].targets[0]
  assert.equal(target.state, 'confirmed')
  assert.equal(target.observedBootId, 'boot-after')
  assert.notEqual(target.observedBootId, '2030-01-01T00:00:30.000Z')
  const update = db.state.log.find(({ sql }) => sql.includes("SET state = 'confirmed'"))
  assert.ok(update, 'la confirmation doit passer par la requête réelle du repository')
  assert.deepEqual(update.parameters, [INTENT_ID, DEVICE.id, 'boot-after'])
})

test('le flux seul accepte la preuve télémétrique sans exiger les ports d\u2019écriture admin', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent() })
  const { flow } = composition({ db })
  const result = await flow.acceptTelemetryBootReport({
    deviceId: DEVICE.id, bootId: 'boot-after', bootedAt: '2030-01-01T00:00:30.000Z',
  })
  assert.equal(result.state, 'confirmed')
  assert.equal(result.operationId, OPERATION_ID)
  assert.equal(result.intentId, INTENT_ID)
})

test('un bootId identique à la baseline figée ne produit aucun faux succès', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent() })
  const { server } = composition({ db })
  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reportWithBootId('boot-before')),
  })
  assert.equal(response.statusCode, 202)
  assert.equal(db.state.intents[0].targets[0].state, 'dispatched')
  assert.equal(db.state.intents[0].targets[0].observedBootId, null)
})

test('une preuve télémétrique hors de la fenêtre figée (expiration) ne confirme pas', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent({ expiresAt: '2030-01-01T00:00:20.000Z' }) })
  const { flow } = composition({ db })
  const result = await flow.acceptTelemetryBootReport({
    deviceId: DEVICE.id, bootId: 'boot-after', bootedAt: '2030-01-01T00:00:30.000Z',
  })
  assert.equal(result, null)
  assert.equal(db.state.intents[0].targets[0].state, 'dispatched')
})

test('une baseline figée absente (pre_boot_id vide) interdit la confirmation', async () => {
  const intents = baseIntent()
  intents[0].targets[0].preBootId = null
  const db = createTelemetryDatabaseDouble({ intents })
  const { flow } = composition({ db })
  assert.equal(await flow.acceptTelemetryBootReport({
    deviceId: DEVICE.id, bootId: 'boot-after', bootedAt: '2030-01-01T00:00:30.000Z',
  }), null)
  assert.equal(db.state.intents[0].targets[0].state, 'dispatched')
})

test('une cible non encore dispatchée ne peut jamais être confirmée par télémétrie', async () => {
  const intents = baseIntent()
  intents[0].targets[0].state = 'claimed'
  const db = createTelemetryDatabaseDouble({ intents })
  const { flow } = composition({ db })
  assert.equal(await flow.acceptTelemetryBootReport({
    deviceId: DEVICE.id, bootId: 'boot-after', bootedAt: '2030-01-01T00:00:30.000Z',
  }), null)
  assert.equal(db.state.intents[0].targets[0].state, 'claimed')
})

test('un rapport non authentifié mTLS est refusé avant toute corrélation', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent() })
  const { server, reports } = composition({ db, device: null })
  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reportWithBootId('boot-after')),
  })
  assert.equal(response.statusCode, 401)
  assert.equal(reports.length, 0)
  assert.equal(db.state.intents[0].targets[0].state, 'dispatched')
})

test('la voie reste fail-closed désactivée : télémétrie valide mais aucune confirmation', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent() })
  const { server, reports } = composition({ db, enabled: false })
  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reportWithBootId('boot-after')),
  })
  assert.equal(response.statusCode, 202)
  assert.equal(reports.length, 1)
  assert.equal(db.state.intents[0].targets[0].state, 'dispatched')
  assert.equal(db.state.log.some(({ sql }) => sql.includes("SET state = 'confirmed'")), false)
})

test('un rapport pré-dispatch livré tard avec un autre bootId ne confirme pas la cible', async () => {
  const db = createTelemetryDatabaseDouble({ intents: baseIntent() })
  const { server } = composition({ db })
  // collectedAt (00:00:05) précède le dispatched_at de la cible (00:00:10) :
  // la livraison HTTP a lieu plus tard (NOW 00:01:00), mais la preuve observée
  // appartient à un démarrage antérieur au dispatch et doit être écartée.
  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reportWithBootId('boot-after', '2030-01-01T00:00:05.000Z')),
  })
  assert.equal(response.statusCode, 202)
  assert.equal(db.state.intents[0].targets[0].state, 'dispatched')
  assert.equal(db.state.intents[0].targets[0].observedBootId, null)
  assert.equal(db.state.log.some(({ sql }) => sql.includes("SET state = 'confirmed'")), false)
})
