import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentLoop } from '../src/agent-loop.mjs'

const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const CONFIGURATION = Object.freeze({ central: Object.freeze({ baseUrl: 'https://localhost:8443' }) })
const TASK = Object.freeze({
  operationId: OPERATION_ID,
  lease: Object.freeze({ expiresAt: '2030-01-15T12:00:00.000Z' }),
  adapter: 'companion-runtime',
  action: 'precheck',
})

function harness({
  task = TASK,
  resolveThrows = false,
  renewThrows = false,
  downloadThrows = false,
  eventThrows = false,
  renewal = null,
  rotateThrows = false,
  retentionFailure = false,
  precheck = null,
  inventories = [[]],
} = {}) {
  const calls = []
  let inventoryRead = 0
  const rotated = []
  const loop = createAgentLoop({
    configuration: CONFIGURATION,
    stagingDirectory: '/var/lib/mlc-agent/staging',
    ...(renewal === null ? {} : {
      renewalClient: {
        async renewIfNeeded() {
          calls.push('renewIfNeeded')
          if (renewal === 'echec') throw Object.assign(new Error('renew'), { code: 'MLC_AGENT_RENEWAL_UNAVAILABLE' })
          return renewal === 'renouvele'
            ? { renewed: true, identity: { privateKeyPem: 'k', clientCertificatePem: 'c', caCertificatePem: 'a' } }
            : { renewed: false }
        },
      },
      rotateIdentity: async ({ identity }) => {
        calls.push('rotateIdentity')
        rotated.push(identity)
        if (rotateThrows) throw Object.assign(new Error('rotate'), { code: 'MLC_AGENT_IDENTITY_ROTATION_UNAVAILABLE' })
        return { identityDirectory: '/var/lib/mlc-agent/identity', previousDirectory: '/var/lib/mlc-agent/identity.previous-1' }
      },
      retention: {
        async purge() {
          calls.push('purge')
          if (retentionFailure) throw Object.assign(new Error('purge'), { code: 'MLC_AGENT_IDENTITY_RETENTION_UNAVAILABLE' })
          return { removed: [], kept: [], skipped: [] }
        },
      },
    }),
    pollClient: {
      async poll() {
        calls.push('poll')
        return { task }
      },
    },
    registry: {
      resolveTask(input) {
        calls.push(['resolveTask', input])
        if (resolveThrows) throw Object.assign(new Error('inconnu'), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })
        return { operationId: input.operationId, adapter: input.adapter, action: input.action, leaseExpiresAt: input.lease.expiresAt }
      },
    },
    stateStore: {
      async list() {
        const records = inventories[Math.min(inventoryRead, inventories.length - 1)]
        inventoryRead += 1
        if (records instanceof Error) throw records
        return records
      },
      async load(operationId) {
        calls.push(['load', operationId])
        const records = inventories[Math.max(0, inventoryRead - 1)]
        if (records instanceof Error) throw records
        return records.find((record) => record.operationId === operationId) ?? null
      },
      async save(record) {
        calls.push(['save', record.state])
        return record
      },
    },
    operationClient: {
      async renewLease({ operationId }) {
        calls.push(['renewLease', operationId])
        if (renewThrows) throw Object.assign(new Error('lease'), { code: 'MLC_AGENT_OPERATION_UNAVAILABLE' })
        return { operationId, lease: { expiresAt: '2030-01-15T12:30:00.000Z' } }
      },
      async reportEvent({ operationId, event }) {
        calls.push(['reportEvent', operationId, event.code])
        if (eventThrows) throw Object.assign(new Error('event'), { code: 'MLC_AGENT_OPERATION_UNAVAILABLE' })
        return { operationId, phase: event.phase, percent: event.percent, code: event.code }
      },
    },
    artifactClient: {
      async download({ operationId }) {
        calls.push(['download', operationId])
        if (downloadThrows) throw Object.assign(new Error('artefact'), { code: 'MLC_AGENT_ARTIFACT_UNAVAILABLE' })
        return { sha256: 'a'.repeat(64), byteSize: 12, artifactPath: `/var/lib/mlc-agent/staging/artifact-${operationId}` }
      },
    },
    ...(precheck === null ? {} : {
      privilegedClient: {
        async runPrecheck(request) {
          calls.push(['runPrecheck', request.operationId])
          if (precheck === 'echec') throw Object.assign(new Error('refus'), { code: 'MLC_AGENT_PRIVILEGED_UNAVAILABLE' })
          return { command: 'precheck', operationId: request.operationId, sha256: request.sha256, checkedAt: '2026-11-29T10:00:01.000Z' }
        },
      },
    }),
    logger: { info(event) { calls.push(['log', event.event]) } },
    now: () => new Date('2030-01-15T11:55:00.000Z'),
  })
  return { loop, calls }
}

test('runOnce reste inactif sans tâche et ne touche à aucune capacité locale', async () => {
  const { loop, calls } = harness({ task: null })
  assert.deepEqual(await loop.runOnce(), { action: 'idle' })
  assert.deepEqual(calls, ['poll'])
})

test('runOnce refuse une tâche hors registre sans état, staging ni événement', async () => {
  const { loop, calls } = harness({ resolveThrows: true })
  assert.deepEqual(await loop.runOnce(), { action: 'rejected', reason: 'unsupported-adapter' })
  assert.deepEqual(calls, ['poll', ['resolveTask', TASK], ['log', 'mlc_agent.operation_rejected']])
})

test('runOnce exécute claim, renouvellement, staging, vérification et événement dans cet ordre', async () => {
  const { loop, calls } = harness()
  assert.deepEqual(await loop.runOnce(), { action: 'verified', operationId: OPERATION_ID })
  assert.deepEqual(calls, [
    'poll',
    ['resolveTask', TASK],
    ['save', 'claimed'],
    ['renewLease', OPERATION_ID],
    ['download', OPERATION_ID],
    ['save', 'verified'],
    ['reportEvent', OPERATION_ID, 'artifact.verified'],
    ['log', 'mlc_agent.operation_verified'],
  ])
})

test('runOnce persiste un échec expurgé lorsque le renouvellement échoue avant tout téléchargement', async () => {
  const { loop, calls } = harness({ renewThrows: true })
  assert.deepEqual(await loop.runOnce(), { action: 'failed', reason: 'lease-renewal-failed' })
  assert.deepEqual(calls, [
    'poll',
    ['resolveTask', TASK],
    ['save', 'claimed'],
    ['renewLease', OPERATION_ID],
    ['save', 'failed'],
    ['log', 'mlc_agent.operation_failed'],
  ])
})

test('runOnce exécute le précontrôle privilégié après vérification et avant l événement', async () => {
  const { loop, calls } = harness({ precheck: 'ok' })
  assert.deepEqual(await loop.runOnce(), { action: 'verified', operationId: TASK.operationId })

  const ordered = calls.map((entry) => (Array.isArray(entry) ? entry[0] : entry))
  assert.deepEqual(ordered, [
    'poll',
    'resolveTask',
    'save',
    'renewLease',
    'download',
    'save',
    'runPrecheck',
    'reportEvent',
    'log',
  ])
  assert.deepEqual(calls.filter((entry) => Array.isArray(entry) && entry[0] === 'save').map((entry) => entry[1]), [
    'claimed',
    'verified',
  ])
})

test('runOnce persiste un échec expurgé lorsque le précontrôle privilégié refuse sans remonter d événement', async () => {
  const { loop, calls } = harness({ precheck: 'echec' })
  assert.deepEqual(await loop.runOnce(), { action: 'failed', reason: 'precheck-failed' })
  assert.deepEqual(calls.slice(-2), [['save', 'failed'], ['log', 'mlc_agent.operation_failed']])
  assert.equal(calls.some((entry) => Array.isArray(entry) && entry[0] === 'reportEvent'), false)
})

test('runOnce persiste un échec lorsque le téléchargement ou l événement échoue', async () => {
  const download = harness({ downloadThrows: true })
  assert.deepEqual(await download.loop.runOnce(), { action: 'failed', reason: 'artifact-unavailable' })
  assert.deepEqual(download.calls.slice(-2), [['save', 'failed'], ['log', 'mlc_agent.operation_failed']])

  const event = harness({ eventThrows: true })
  assert.deepEqual(await event.loop.runOnce(), { action: 'failed', reason: 'event-report-failed' })
  assert.deepEqual(event.calls.slice(-2), [['save', 'failed'], ['log', 'mlc_agent.operation_failed']])
})

test('runOnce ne renouvelle ni ne tourne l identité hors fenêtre J-30', async () => {
  const { loop, calls } = harness({ renewal: 'a-jour', task: null })
  assert.deepEqual(await loop.runOnce(), { action: 'idle' })
  assert.deepEqual(calls, ['renewIfNeeded', 'poll'])
})

test('runOnce publie l identité renouvelée avant de poller', async () => {
  const { loop, calls } = harness({ renewal: 'renouvele', task: null })
  assert.deepEqual(await loop.runOnce(), { action: 'idle' })
  assert.deepEqual(calls, ['renewIfNeeded', 'rotateIdentity', 'purge', 'poll'])
})

test('runOnce ne purge jamais lorsqu aucune rotation n a eu lieu', async () => {
  const { loop, calls } = harness({ renewal: 'a-jour', task: null })
  assert.deepEqual(await loop.runOnce(), { action: 'idle' })
  assert.deepEqual(calls, ['renewIfNeeded', 'poll'])
})

test('runOnce purge les identités précédentes après une rotation réussie sans bloquer le poll', async () => {
  const { loop, calls } = harness({ renewal: 'renouvele', retentionFailure: true, task: null })
  assert.deepEqual(await loop.runOnce(), { action: 'idle' })
  assert.deepEqual(calls, [
    'renewIfNeeded',
    'rotateIdentity',
    'purge',
    ['log', 'mlc_agent.retention_failed'],
    'poll',
  ])
})

test('runOnce survit à un échec de renouvellement ou de rotation sans perdre l identité courante', async () => {
  const renewalFailure = harness({ renewal: 'echec', task: null })
  assert.deepEqual(await renewalFailure.loop.runOnce(), { action: 'idle' })
  assert.deepEqual(renewalFailure.calls, ['renewIfNeeded', ['log', 'mlc_agent.renewal_failed'], 'poll'])

  const rotationFailure = harness({ renewal: 'renouvele', rotateThrows: true, task: null })
  assert.deepEqual(await rotationFailure.loop.runOnce(), { action: 'idle' })
  assert.deepEqual(rotationFailure.calls, [
    'renewIfNeeded',
    'rotateIdentity',
    ['log', 'mlc_agent.rotation_failed'],
    'poll',
  ])
})

function persisted(state, overrides = {}) {
  return Object.freeze({
    formatVersion: 1,
    operationId: OPERATION_ID,
    leaseExpiresAt: '2030-01-15T12:00:00.000Z',
    adapter: 'companion-runtime',
    action: 'precheck',
    state,
    updatedAt: '2030-01-15T11:45:00.000Z',
    ...overrides,
  })
}

test('runOnce consulte le resumer et bloque globalement les états actifs, expirés ou privilégiés sans poll, téléchargement ni helper', async () => {
  for (const state of ['staging', 'awaiting-privileged-action', 'installing', 'restarting', 'verifying-result']) {
    const { loop, calls } = harness({ inventories: [[persisted(state)]] })
    assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
    assert.deepEqual(calls, [['load', OPERATION_ID], ['log', 'mlc_agent.operation_blocked']])
  }

  const expired = harness({ inventories: [[persisted('staging', { leaseExpiresAt: '2030-01-15T11:49:59.000Z' })]] })
  assert.deepEqual(await expired.loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.deepEqual(expired.calls, [['load', OPERATION_ID], ['log', 'mlc_agent.operation_blocked']])
})

test('runOnce ne traite une tâche neuve qu après un inventaire vide stable et bloque à l erreur sans divulgation', async () => {
  const noState = harness({ inventories: [[], []] })
  assert.deepEqual(await noState.loop.runOnce(), { action: 'verified', operationId: OPERATION_ID })

  const race = harness({ inventories: [[], [persisted('staging')]] })
  assert.deepEqual(await race.loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.equal(race.calls.some((entry) => Array.isArray(entry) && ['save', 'renewLease', 'download', 'runPrecheck'].includes(entry[0])), false)

  const unavailable = harness({ inventories: [new Error('fixture-state-secret')] })
  assert.deepEqual(await unavailable.loop.runOnce(), { action: 'blocked', reason: 'operation-state-unavailable' })
  assert.deepEqual(unavailable.calls, [['log', 'mlc_agent.operation_blocked']])
})

const REBOOT_TASK = Object.freeze({
  operationId: OPERATION_ID,
  adapter: 'companion-runtime',
  action: 'reboot',
  lease: Object.freeze({ expiresAt: '2030-01-15T12:00:00.000Z' }),
  reboot: Object.freeze({
    intentId: '33333333-3333-4333-8333-333333333333',
    deviceId: '44444444-4444-4444-8444-444444444444',
    executionNonce: 'nonce-execution-0001',
    expiresAt: '2030-01-15T11:59:00.000Z',
    targetDigest: 'b'.repeat(64),
  }),
})

function rebootLoop({ rebootEnabled, localDeviceId = null }) {
  return createAgentLoop({
    configuration: { central: { baseUrl: 'https://localhost:8443' }, rebootEnabled },
    localDeviceId,
    pollClient: { async poll() { return { task: REBOOT_TASK } } },
    stateStore: { async list() { return [] }, async load() { return null }, async save(record) { return record } },
    operationClient: { async renewLease() {}, async reportEvent() {} },
    artifactClient: { async download() {} },
    logger: { info() {} },
    now: () => new Date('2030-01-15T11:55:00.000Z'),
  })
}

test('runOnce propage rebootEnabled au registre par défaut : reboot déclaré seulement si activé', async () => {
  const disabled = await rebootLoop({ rebootEnabled: false }).runOnce()
  assert.deepEqual(disabled, { action: 'rejected', reason: 'unsupported-adapter' })

  // Activé mais sans identité locale établie : le registre reste fermé, donc
  // reboot n'est même pas résolu (aucune frontière sollicitée).
  const withoutIdentity = await rebootLoop({ rebootEnabled: true }).runOnce()
  assert.deepEqual(withoutIdentity, { action: 'rejected', reason: 'unsupported-adapter' })

  const enabled = await rebootLoop({ rebootEnabled: true, localDeviceId: REBOOT_TASK.reboot.deviceId }).runOnce()
  assert.deepEqual(enabled, { action: 'rejected', reason: 'reboot-boundary-unavailable' })
})
