import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentLoop } from '../src/agent-loop.mjs'

const operationId = '11111111-1111-4111-8111-111111111111'
const reboot = Object.freeze({
  intentId: '22222222-2222-4222-8222-222222222222',
  deviceId: '33333333-3333-4333-8333-333333333333',
  executionNonce: 'nonce-opaque-test-value',
  expiresAt: '2030-01-01T00:05:00.000Z',
  targetDigest: 'a'.repeat(64),
})

test('boucle agent route reboot vers la frontière dédiée après persistance atomique, sans artefact ni rejeu', async () => {
  const calls = []
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' }, rebootEnabled: true },
    localDeviceId: reboot.deviceId,
    pollClient: { async poll() { return { task: { operationId, lease: { expiresAt: '2030-01-01T00:01:00.000Z' }, adapter: 'companion-runtime', action: 'reboot', reboot } } } },
    registry: { resolveTask() { return { operationId, leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot', reboot } } },
    stateStore: { async list() { return [] }, async load() { return null }, async save(record) { calls.push(['save', record]); return record } },
    operationClient: { async renewLease() { calls.push(['renew']); return {} }, async reportEvent() { calls.push(['event']); return {} }, async reportRebootDispatched(input) { calls.push(['reportRebootDispatched', input]); return { operationId, state: 'dispatched' } } },
    artifactClient: { async download() { calls.push(['download']); return {} } },
    privilegedClient: { async requestReboot(request) { calls.push(['requestReboot', request]); return { status: 'accepted' } } },
    logger: { info() {} },
    now: () => new Date('2030-01-01T00:00:00.000Z'),
  })
  assert.deepEqual(await loop.runOnce(), { action: 'dispatched', operationId })
  assert.deepEqual(calls.map(([name]) => name), ['save', 'requestReboot', 'reportRebootDispatched', 'save'])
  assert.deepEqual(calls[0][1], { formatVersion: 1, kind: 'reboot', operationId, intentId: reboot.intentId, deviceId: reboot.deviceId, executionNonce: reboot.executionNonce, expiresAt: reboot.expiresAt, targetDigest: reboot.targetDigest, leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot', state: 'awaiting-privileged-action', updatedAt: '2030-01-01T00:00:00.000Z' })
  assert.deepEqual(calls[1][1], { operationId, ...reboot })
  assert.deepEqual(calls[2][1], { configuration: { central: { baseUrl: 'https://centrale.invalid' }, rebootEnabled: true }, operationId })
})

test('après crash, la reconnexion rapporte execution-unknown sans rejouer la frontière privilégiée', async () => {
  const calls = []
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' } },
    pollClient: { async poll() { calls.push(['poll']); return { task: null } } },
    registry: { resolveTask() { throw new Error('non appelé') } },
    stateStore: {
      async list() { return [{ operationId, kind: 'reboot', state: 'execution-unknown', expiresAt: '2030-01-01T00:05:00.000Z' }] },
      async load() { return { operationId, kind: 'reboot', state: 'execution-unknown', expiresAt: '2030-01-01T00:05:00.000Z' } },
      async save() { throw new Error('non appelé') },
    },
    operationClient: { async renewLease() {}, async reportEvent() {}, async reportRebootUnknown(input) { calls.push(['unknown', input]); return { operationId, state: 'execution-unknown' } } },
    artifactClient: { async download() { throw new Error('non appelé') } },
    privilegedClient: { async requestReboot() { throw new Error('ne doit jamais rejouer') } },
    logger: { info() {} },
    now: () => new Date('2030-01-01T00:01:00.000Z'),
  })
  assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.deepEqual(calls, [['unknown', { configuration: { central: { baseUrl: 'https://centrale.invalid' } }, operationId }]])
})

test('après acceptation suivie d un crash avant sauvegarde, awaiting-privileged-action devient incertain et est signalé sans rejeu', async () => {
  const calls = []
  const awaiting = {
    formatVersion: 1, kind: 'reboot', operationId, intentId: reboot.intentId, deviceId: reboot.deviceId,
    executionNonce: reboot.executionNonce, expiresAt: reboot.expiresAt, targetDigest: reboot.targetDigest,
    leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot',
    state: 'awaiting-privileged-action', updatedAt: '2030-01-01T00:00:00.000Z',
  }
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' } },
    pollClient: { async poll() { calls.push(['poll']); return { task: null } } },
    registry: { resolveTask() { throw new Error('non appelé') } },
    stateStore: {
      async list() { return [awaiting] }, async load() { return awaiting },
      async save(record, options) { calls.push(['save', record, options]); return record },
    },
    operationClient: { async renewLease() {}, async reportEvent() {}, async reportRebootUnknown(input) { calls.push(['unknown', input]); return { operationId, state: 'execution-unknown' } } },
    artifactClient: { async download() { throw new Error('non appelé') } },
    privilegedClient: { async requestReboot() { throw new Error('ne doit jamais rejouer') } },
    logger: { info() {} }, now: () => new Date('2030-01-01T00:01:00.000Z'),
  })
  assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.deepEqual(calls, [
    ['save', { ...awaiting, state: 'execution-unknown', updatedAt: '2030-01-01T00:01:00.000Z' }, { expectedState: 'awaiting-privileged-action' }],
    ['unknown', { configuration: { central: { baseUrl: 'https://centrale.invalid' } }, operationId }],
  ])
})

test('après perte de connexion, l incertitude persistée est re-signalée à la reconnexion sans rejeu et sans nouvelle sauvegarde', async () => {
  const calls = []
  const awaiting = {
    formatVersion: 1, kind: 'reboot', operationId, intentId: reboot.intentId, deviceId: reboot.deviceId,
    executionNonce: reboot.executionNonce, expiresAt: reboot.expiresAt, targetDigest: reboot.targetDigest,
    leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot',
    state: 'awaiting-privileged-action', updatedAt: '2030-01-01T00:00:00.000Z',
  }
  let stored = awaiting
  let reportAttempts = 0
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' } },
    pollClient: { async poll() { calls.push(['poll']); return { task: null } } },
    registry: { resolveTask() { throw new Error('non appelé') } },
    stateStore: {
      async list() { return [stored] },
      async load() { return stored },
      async save(record, options) { calls.push(['save', record, options]); stored = record; return record },
    },
    operationClient: {
      async renewLease() {}, async reportEvent() {},
      async reportRebootUnknown(input) {
        reportAttempts += 1
        calls.push(['unknown', input, reportAttempts])
        // Première reconnexion : le réseau est encore coupé.
        if (reportAttempts === 1) throw new Error('reseau-indisponible')
        return { operationId, state: 'execution-unknown' }
      },
    },
    artifactClient: { async download() { throw new Error('non appelé') } },
    privilegedClient: { async requestReboot() { throw new Error('ne doit jamais rejouer') } },
    logger: { info() {} }, now: () => new Date('2030-01-01T00:01:00.000Z'),
  })
  assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  // Une seule transition durable, puis deux tentatives de signalement idempotent.
  assert.deepEqual(calls.map(([name]) => name), ['save', 'unknown', 'unknown'])
  assert.equal(reportAttempts, 2)
  assert.deepEqual(calls[0][1], { ...awaiting, state: 'execution-unknown', updatedAt: '2030-01-01T00:01:00.000Z' })
  assert.equal(stored.state, 'execution-unknown')
})

test('si la persistance de l incertitude échoue, rien n est signalé et root n est jamais rejoué', async () => {
  const calls = []
  const awaiting = {
    formatVersion: 1, kind: 'reboot', operationId, intentId: reboot.intentId, deviceId: reboot.deviceId,
    executionNonce: reboot.executionNonce, expiresAt: reboot.expiresAt, targetDigest: reboot.targetDigest,
    leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot',
    state: 'awaiting-privileged-action', updatedAt: '2030-01-01T00:00:00.000Z',
  }
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' } },
    pollClient: { async poll() { calls.push(['poll']); return { task: null } } },
    registry: { resolveTask() { throw new Error('non appelé') } },
    stateStore: {
      async list() { return [awaiting] }, async load() { return awaiting },
      async save() { calls.push(['save']); throw new Error('disque-indisponible') },
    },
    operationClient: { async renewLease() {}, async reportEvent() {}, async reportRebootUnknown() { calls.push(['unknown']) } },
    artifactClient: { async download() { throw new Error('non appelé') } },
    privilegedClient: { async requestReboot() { throw new Error('ne doit jamais rejouer') } },
    logger: { info() {} }, now: () => new Date('2030-01-01T00:01:00.000Z'),
  })
  assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.deepEqual(calls, [['save']])
})

test('une intention reboot adressée à un autre appareil est rejetée sans état, sans ordre et sans rapport', async () => {
  const other = { ...reboot, deviceId: '44444444-4444-4444-8444-444444444444' }
  const calls = []
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' }, rebootEnabled: true },
    localDeviceId: reboot.deviceId,
    pollClient: { async poll() { return { task: { operationId, lease: { expiresAt: '2030-01-01T00:01:00.000Z' }, adapter: 'companion-runtime', action: 'reboot', reboot: other } } } },
    // Registre doublé sans identité locale : c'est la validation d'enveloppe de
    // la boucle qui doit refuser, pas seulement la résolution d'adaptateur.
    registry: { resolveTask() { return { operationId, leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot', reboot: other } } },
    stateStore: {
      async list() { return [] },
      async load() { return null },
      async save(record) { calls.push(['save', record]); return record },
    },
    operationClient: {
      async renewLease() { calls.push(['renew']) },
      async reportEvent() { calls.push(['event']) },
      async reportRebootDispatched() { calls.push(['dispatched']); return { operationId, state: 'dispatched' } },
      async reportRebootUnknown() { calls.push(['unknown']); return { operationId, state: 'execution-unknown' } },
    },
    artifactClient: { async download() { calls.push(['download']); return {} } },
    privilegedClient: { async requestReboot() { calls.push(['requestReboot']); return { status: 'accepted' } } },
    logger: { info() {} },
    now: () => new Date('2030-01-01T00:00:00.000Z'),
  })

  assert.deepEqual(await loop.runOnce(), { action: 'rejected', reason: 'reboot-target-mismatch' })
  assert.deepEqual(calls, [])
})

test('sans identité locale établie, aucune intention reboot n est acceptée ni exécutée', async () => {
  const calls = []
  const loop = createAgentLoop({
    configuration: { central: { baseUrl: 'https://centrale.invalid' }, rebootEnabled: true },
    pollClient: { async poll() { return { task: { operationId, lease: { expiresAt: '2030-01-01T00:01:00.000Z' }, adapter: 'companion-runtime', action: 'reboot', reboot } } } },
    registry: { resolveTask() { return { operationId, leaseExpiresAt: '2030-01-01T00:01:00.000Z', adapter: 'companion-runtime', action: 'reboot', reboot } } },
    stateStore: {
      async list() { return [] },
      async load() { return null },
      async save(record) { calls.push(['save', record]); return record },
    },
    operationClient: {
      async renewLease() { calls.push(['renew']) },
      async reportEvent() { calls.push(['event']) },
      async reportRebootDispatched() { calls.push(['dispatched']); return { operationId, state: 'dispatched' } },
    },
    artifactClient: { async download() { calls.push(['download']); return {} } },
    privilegedClient: { async requestReboot() { calls.push(['requestReboot']); return { status: 'accepted' } } },
    logger: { info() {} },
    now: () => new Date('2030-01-01T00:00:00.000Z'),
  })

  assert.deepEqual(await loop.runOnce(), { action: 'rejected', reason: 'reboot-target-mismatch' })
  assert.deepEqual(calls, [])
})

test('une identité locale mal formée est refusée à la composition de la boucle', () => {
  for (const localDeviceId of ['pas-un-uuid', '', 42, {}]) {
    assert.throws(() => createAgentLoop({
      configuration: { central: { baseUrl: 'https://centrale.invalid' } },
      localDeviceId,
      pollClient: { async poll() { return { task: null } } },
      stateStore: { async list() { return [] }, async load() { return null }, async save() {} },
      operationClient: { async renewLease() {}, async reportEvent() {} },
      artifactClient: { async download() {} },
      logger: { info() {} },
    }), { code: 'MLC_AGENT_LOOP_UNAVAILABLE' })
  }
})
