import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperationResumer } from '../src/operation-resume.mjs'

const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2030-01-15T11:50:00.000Z')

function record(state, overrides = {}) {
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

function resumerFor(stored) {
  const reads = []
  const resumer = createOperationResumer({
    loadState: async (operationId) => {
      reads.push(operationId)
      return stored
    },
    now: () => NOW,
  })
  return { resumer, reads }
}

test('resume ne rejoue jamais une action privilégiée et exige une décision opérateur', async () => {
  for (const state of ['awaiting-privileged-action', 'installing', 'restarting', 'verifying-result']) {
    const { resumer } = resumerFor(record(state))
    assert.deepEqual(await resumer.resume({ operationId: OPERATION_ID }), {
      action: 'require-operator-decision',
      state,
      operationId: OPERATION_ID,
    })
  }
})

test('resume exige une décision opérateur même pour les états staging valides', async () => {
  for (const state of ['claimed', 'staging', 'verified']) {
    const { resumer } = resumerFor(record(state))
    assert.deepEqual(await resumer.resume({ operationId: OPERATION_ID }), {
      action: 'require-operator-decision',
      state,
      operationId: OPERATION_ID,
    })
  }
})

test('resume arrête sur lease expirée sans toucher au disque et reste inactif sur état terminal', async () => {
  const expired = resumerFor(record('staging', { leaseExpiresAt: '2030-01-15T11:49:59.000Z' }))
  assert.deepEqual(await expired.resumer.resume({ operationId: OPERATION_ID }), {
    action: 'stop',
    reason: 'lease-expired',
    state: 'staging',
    operationId: OPERATION_ID,
  })

  for (const state of ['done', 'failed', 'stopped-lease-lost']) {
    const { resumer } = resumerFor(record(state))
    assert.deepEqual(await resumer.resume({ operationId: OPERATION_ID }), {
      action: 'idle',
      state,
      operationId: OPERATION_ID,
    })
  }
})

test('resume reste inactif sans état local et refuse un identifiant invalide', async () => {
  const empty = resumerFor(null)
  assert.deepEqual(await empty.resumer.resume({ operationId: OPERATION_ID }), { action: 'idle' })
  assert.deepEqual(empty.reads, [OPERATION_ID])

  const { resumer, reads } = resumerFor(null)
  await assert.rejects(resumer.resume({ operationId: 'pas-un-uuid' }), {
    code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE',
  })
  assert.deepEqual(reads, [])
})
