import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootPrivilegedClient } from '../src/reboot-privileged-client.mjs'

const REQUEST = Object.freeze({
  operationId: '11111111-1111-4111-8111-111111111111',
  intentId: '22222222-2222-4222-8222-222222222222',
  deviceId: '33333333-3333-4333-8333-333333333333',
  executionNonce: 'nonce-opaque-test-value',
  expiresAt: '2030-01-01T00:05:00.000Z',
  targetDigest: 'a'.repeat(64),
})

test('frontière reboot dédiée est désactivée par défaut avant toute exécution', async () => {
  let calls = 0
  const client = createRebootPrivilegedClient({ run: async () => { calls += 1 } })
  await assert.rejects(client.requestReboot(REQUEST), { code: 'MLC_AGENT_REBOOT_DISABLED' })
  assert.equal(calls, 0)
})

test('frontière reboot active refuse sans R-01/R-02/R-03 avant toute exécution', async () => {
  let calls = 0
  const client = createRebootPrivilegedClient({ enabled: true, run: async () => { calls += 1; return { status: 'accepted' } } })
  await assert.rejects(client.requestReboot(REQUEST), { code: 'MLC_AGENT_REBOOT_RUNTIME_NOT_ESTABLISHED' })
  assert.equal(calls, 0)
})

test('frontière reboot ne transmet qu une grammaire fermée au double privilégié', async () => {
  const calls = []
  const client = createRebootPrivilegedClient({
    enabled: true,
    runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    now: () => new Date('2030-01-01T00:00:00.000Z'),
    run: async (request) => { calls.push(request); return { status: 'accepted' } },
  })
  assert.deepEqual(await client.requestReboot(REQUEST), { status: 'accepted' })
  assert.deepEqual(calls, [REQUEST])
  await assert.rejects(client.requestReboot({ ...REQUEST, command: 'reboot now' }), { code: 'MLC_AGENT_REBOOT_UNAVAILABLE' })
  assert.equal(calls.length, 1)
})
