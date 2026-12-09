import test from 'node:test'
import assert from 'node:assert/strict'
import { createAdapterRegistry } from '../src/adapter-registry.mjs'
import { createOperationStateStore } from '../src/operation-state-store.mjs'
import { createOperationResumer } from '../src/operation-resume.mjs'

const OPERATION_ID = '11111111-1111-4111-8111-111111111111'
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = '33333333-3333-4333-8333-333333333333'
const REBOOT = Object.freeze({
  intentId: INTENT_ID,
  deviceId: DEVICE_ID,
  executionNonce: 'nonce-opaque-test-value',
  expiresAt: '2030-01-01T00:05:00.000Z',
  targetDigest: 'a'.repeat(64),
})
const TASK = Object.freeze({
  operationId: OPERATION_ID,
  lease: Object.freeze({ expiresAt: '2030-01-01T00:01:00.000Z' }),
  adapter: 'companion-runtime',
  action: 'reboot',
  reboot: REBOOT,
})
const RECORD = Object.freeze({
  formatVersion: 1,
  kind: 'reboot',
  operationId: OPERATION_ID,
  intentId: INTENT_ID,
  deviceId: DEVICE_ID,
  executionNonce: REBOOT.executionNonce,
  expiresAt: REBOOT.expiresAt,
  targetDigest: REBOOT.targetDigest,
  leaseExpiresAt: TASK.lease.expiresAt,
  adapter: 'companion-runtime',
  action: 'reboot',
  state: 'awaiting-privileged-action',
  updatedAt: '2030-01-01T00:00:00.000Z',
})

function memoryFilesystem() {
  const files = new Map()
  return {
    async mkdir(path) { if (files.has(path)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); files.set(path, null) },
    async writeFile(path, contents) { files.set(path, contents) },
    async rename(from, to) { files.set(to, files.get(from)); files.delete(from) },
    async readFile(path) { if (!files.has(path) || files.get(path) === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(path) },
    async readdir(path) { const names = [...files.keys()].filter((entry) => entry.startsWith(`${path}/`)).map((entry) => entry.slice(path.length + 1)); if (names.length === 0 && !files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return names },
    async rm(path) { for (const entry of [...files.keys()]) if (entry === path || entry.startsWith(`${path}/`)) files.delete(entry) },
  }
}

test('contrat agent reboot : registre dédié, état atomique complet et reprise sans rejeu', async () => {
  assert.throws(() => createAdapterRegistry().resolveTask(TASK), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })
  const resolved = createAdapterRegistry({ rebootEnabled: true, localDeviceId: DEVICE_ID }).resolveTask(TASK)
  assert.deepEqual(resolved, { operationId: OPERATION_ID, adapter: 'companion-runtime', action: 'reboot', leaseExpiresAt: TASK.lease.expiresAt, reboot: REBOOT })

  const store = createOperationStateStore({ filesystem: memoryFilesystem(), createId: () => 'fixture' })
  assert.deepEqual(await store.save(RECORD), RECORD)
  const resumer = createOperationResumer({ stateStore: store, now: () => new Date('2030-01-01T00:00:30.000Z') })
  assert.deepEqual(await resumer.resume({ operationId: OPERATION_ID }), {
    action: 'require-operator-decision', state: 'awaiting-privileged-action', operationId: OPERATION_ID,
  })
})
