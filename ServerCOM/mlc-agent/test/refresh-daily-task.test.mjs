import test from 'node:test'
import assert from 'node:assert/strict'
import { createAdapterRegistry } from '../src/adapter-registry.mjs'

const task = Object.freeze({
  operationId: '22222222-2222-4222-8222-222222222222', adapter: 'companion-runtime', action: 'refresh-daily-variables',
  lease: Object.freeze({ expiresAt: '2030-01-15T12:00:00.000Z' }),
  refresh: Object.freeze({ requestId: '33333333-3333-4333-8333-333333333333', deviceId: '44444444-4444-4444-8444-444444444444', expiresAt: '2030-01-15T11:59:00.000Z' }),
})
test('refresh daily exige la cible locale et conserve la corrélation', () => {
  const registry = createAdapterRegistry({ localDeviceId: task.refresh.deviceId })
  assert.deepEqual(registry.resolveTask(task).refresh, task.refresh)
  assert.throws(() => createAdapterRegistry({ localDeviceId: '55555555-5555-4555-8555-555555555555' }).resolveTask(task), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })
})
