import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createApplication } from '../src/application.mjs'
import { createRebootRuntimePrerequisites } from '../src/reboot-runtime-prerequisites.mjs'
import { createHealthServer } from '../src/http-server.mjs'

// Activation de la voie reboot distante sur doubles. Aucun serveur réseau
// n'est ouvert : les routes sont excitées par emitter, les clients PostgreSQL
// et mTLS sont des doubles déterministes.
const DEVICE_ID = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2030-01-01T00:00:00.000Z')

function createRebootRepositoryDouble() {
  const intents = new Map()
  const requestKeys = new Map()
  return {
    async resolveTargets(deviceIds) {
      return deviceIds.map((deviceId) => ({ deviceId, devicePublicId: 'pi-1', displayName: 'Pi 1', status: 'ready', bootId: 'boot-before' }))
    },
    async saveDraft(draft, { actor, idempotencyKey }) {
      intents.set(draft.intentId, { ...draft, requestedBy: actor, targets: draft.targets.map((target) => ({ ...target })), results: [] })
      requestKeys.set(`${actor}:${idempotencyKey}`, draft.intentId)
    },
    async loadDraft(intentId) {
      const intent = intents.get(intentId)
      return intent ? { ...intent, state: 'draft' } : null
    },
    async confirm({ intentId, actor, confirmedAt, expiresAt, targetDigest, targets }) {
      const intent = intents.get(intentId)
      if (!intent || intent.requestedBy !== actor || intent.targetDigest !== targetDigest) return null
      intent.state = 'accepted'
      intent.confirmedAt = confirmedAt
      intent.expiresAt = expiresAt
      intent.targets = targets.map((target) => ({ ...target, state: 'queued' }))
      intent.results = targets.map(({ deviceId, operationId }) => ({ deviceId, operationId, state: 'queued' }))
      return { state: 'accepted' }
    },
    async loadIntent(intentId) {
      const intent = intents.get(intentId)
      return intent ? { requestedBy: intent.requestedBy, state: intent.state, results: intent.results } : null
    },
    async claim({ deviceId, now }) {
      for (const intent of intents.values()) {
        if (intent.state !== 'accepted') continue
        if (Date.parse(intent.expiresAt) <= now.getTime()) continue
        const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && candidate.state === 'queued')
        if (!target) continue
        target.state = 'claimed'
        return {
          intentId: intent.intentId,
          operationId: target.operationId,
          deviceId,
          executionNonce: target.executionNonce,
          expiresAt: intent.expiresAt,
          targetDigest: intent.targetDigest,
        }
      }
      return null
    },
    async markDispatched({ deviceId, operationId }) {
      for (const intent of intents.values()) {
        const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && candidate.operationId === operationId)
        if (target) { target.state = 'dispatched'; return { deviceId, operationId, state: 'dispatched' } }
      }
      return null
    },
    async markExecutionUnknown() { return null },
    async recordBootEvidence({ deviceId, operationId, bootId, bootedAt }) {
      for (const intent of intents.values()) {
        const target = intent.targets.find((candidate) => candidate.deviceId === deviceId && candidate.operationId === operationId)
        if (!target || target.state !== 'claimed') continue
        target.state = 'confirmed'
        target.observedBootId = bootId
        target.bootedAt = bootedAt
        return { deviceId, operationId, state: 'confirmed' }
      }
      return null
    },
    async recordBootEvidenceFromTelemetry() { return null },
  }
}

function createApplicationWithDoubles({ rebootRepository = createRebootRepositoryDouble(), runtimePrerequisites } = {}) {
  return createApplication({
    environment: {
      MLC_DATABASE_URL: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
      MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
      MLC_RESTART_SCHEDULE: 'off',
      // Ces scénarios portent sur la voie reboot ACTIVÉE ; l'activation est
      // désormais par défaut, MLC_REBOOT_ENABLED=false la coupe.
      MLC_REBOOT_ENABLED: 'true',
    },
    createDatabase() { return { ping: async () => true } },
    createCredentialStore() { return { authenticate: async () => false } },
    createSessionStore() { return { verifyCsrf: (sessionId, token) => token === 'csrf-token', validate: () => ({ valid: false }), revoke: () => false } },
    createAuditLog() { return { append: async () => {} } },
    createArtifactStore() { return { openVerifiedReadStream: async () => {} } },
    createOperationRepository() { return { expireLeases: async () => [] } },
    createRebootIntentRepository() { return rebootRepository },
    createDeviceIdentityRepository() { return { authenticate: async () => null } },
    createDeviceRepository() { return { findById: async (id) => (id === DEVICE_ID ? { id, enrollmentState: 'enrolled' } : null) } },
    createDeviceReportRepository() { return { record: async () => ({}) } },
    createEnrollmentRepository() { return { authenticateMtls: async () => null, createInvitation: async () => {}, renewCertificate: async () => ({}) } },
    createMtlsAuthenticator() { return { authenticate: async () => ({ configured: true, device: null }) } },
    createLeaseExpiryWorker() { return { start: async () => {}, stop: () => {} } },
    createHealthServer() { return { listen() {}, close() {}, once() {}, off() {} } },
    createRebootRuntimePrerequisites: runtimePrerequisites
      ? (options) => runtimePrerequisites
      : createRebootRuntimePrerequisites,
  })
}

test('la voie dédiée est composée activée et exécute sélection, confirmation, poll et preuve', async () => {
  const application = createApplicationWithDoubles()
  const flow = application.rebootDedicatedFlow
  assert.ok(flow)

  const draft = await flow.select({ actorId: 'administrator', sessionId: 'session', csrfToken: 'csrf-token', idempotencyKey: 'draft-1', deviceIds: [DEVICE_ID] })
  assert.equal(draft.state, 'draft')
  assert.equal(draft.targets[0].deviceId, DEVICE_ID)

  const accepted = await flow.confirm({ actorId: 'administrator', sessionId: 'session', csrfToken: 'csrf-token', idempotencyKey: 'confirm-1', intentId: draft.intentId, targetDigest: draft.targetDigest })
  assert.equal(accepted.state, 'accepted')

  const envelope = await flow.poll({ deviceId: DEVICE_ID })
  assert.equal(envelope.action, 'reboot')
  assert.equal(envelope.adapter, 'companion-runtime')
  assert.equal(envelope.reboot.deviceId, DEVICE_ID)
  assert.equal(typeof envelope.reboot.executionNonce, 'string')

  const evidence = await flow.acceptPostBootReport({ deviceId: DEVICE_ID, bootId: 'boot-after', bootedAt: '2030-01-01T00:01:00.000Z', rebootEvidence: { operationId: envelope.operationId } })
  assert.equal(evidence.state, 'confirmed')
})

test('un refus CSRF réel empêche toute sélection sans toucher le dépôt', async () => {
  const application = createApplicationWithDoubles()
  const result = await application.rebootDedicatedFlow.select({ actorId: 'administrator', sessionId: 'session', csrfToken: 'wrong', idempotencyKey: 'draft-1', deviceIds: [DEVICE_ID] })
  assert.deepEqual(result, { error: { code: 'csrf-invalid', safe: true } })
})

test('un prérequis R-01/R-02/R-03 absent produit un refus stable, sans crash', async () => {
  for (const broken of [
    { clockAttested: false, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    { clockAttested: true, nonceRegistryDurable: false, postBootEvidenceValidated: true },
    { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: false },
  ]) {
    const application = createApplicationWithDoubles({ runtimePrerequisites: Object.freeze(broken) })
    const result = await application.rebootDedicatedFlow.poll({ deviceId: DEVICE_ID })
    assert.deepEqual(result, { error: { code: 'reboot-runtime-not-established', safe: true } })
  }
})

test('les prérequis runtime réels se ferment quand une preuve manque, sans lever', () => {
  const noClock = createRebootRuntimePrerequisites({ clock: { now: () => new Date('1970-01-01T00:00:00.000Z') }, intentRepository: createRebootRepositoryDouble(), authorization: { verifyDevice: async () => true } })
  assert.equal(noClock.clockAttested, false)

  const throwingClock = createRebootRuntimePrerequisites({ clock: { now: () => { throw new Error('boom') } }, intentRepository: createRebootRepositoryDouble(), authorization: { verifyDevice: async () => true } })
  assert.equal(throwingClock.clockAttested, false)

  const noRepository = createRebootRuntimePrerequisites({ clock: { now: () => NOW }, intentRepository: null, authorization: { verifyDevice: async () => true } })
  assert.equal(noRepository.nonceRegistryDurable, false)
  assert.equal(noRepository.postBootEvidenceValidated, false)
})

test('une enveloppe reboot dédiée est prioritaire sur le poll générique', async () => {
  let genericCalls = 0
  const application = createApplicationWithDoubles()
  const flow = application.rebootDedicatedFlow
  const draft = await flow.select({ actorId: 'administrator', sessionId: 'session', csrfToken: 'csrf-token', idempotencyKey: 'draft-1', deviceIds: [DEVICE_ID] })
  await flow.confirm({ actorId: 'administrator', sessionId: 'session', csrfToken: 'csrf-token', idempotencyKey: 'confirm-1', intentId: draft.intentId, targetDigest: draft.targetDigest })

  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID } }) },
    rebootDedicatedFlow: flow,
    operationRepository: { async expireLeases() { genericCalls += 1; return [] } },
  })
  const response = await invoke(server, { url: '/api/agent/v1/mtls/poll', body: '{}' })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json.action, 'reboot')
  assert.equal(genericCalls, 0)
})

test('une indisponibilité du dépôt reboot ne fait pas tomber le poll générique', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: { id: DEVICE_ID } }) },
    rebootDedicatedFlow: { async poll() { throw new Error('depot-indisponible') } },
  })
  const response = await invoke(server, { url: '/api/agent/v1/mtls/poll', body: '{}' })
  assert.equal(response.statusCode, 503)
  assert.deepEqual(response.json, { error: 'operations_non_configurees' })
})

async function invoke(server, { method = 'POST', url, headers = {}, body = '' }) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, body: '' }
  await new Promise((resolve) => {
    const response = {
      writeHead(statusCode) { result.statusCode = statusCode },
      end(chunk = '') { result.body += chunk; resolve() },
      once() {},
      off() {},
    }
    server.emit('request', request, response)
  })
  return { ...result, json: result.body ? JSON.parse(result.body) : null }
}
