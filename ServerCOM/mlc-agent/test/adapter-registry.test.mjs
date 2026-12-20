import test from 'node:test'
import assert from 'node:assert/strict'
import { createAdapterRegistry } from '../src/adapter-registry.mjs'

const OPERATION_ID = '22222222-2222-4222-8222-222222222222'
const TASK = Object.freeze({
  operationId: OPERATION_ID,
  lease: Object.freeze({ expiresAt: '2030-01-15T12:00:00.000Z' }),
  adapter: 'companion-runtime',
  action: 'precheck',
})

test('resolveTask accepte uniquement le couple déclaré et retourne une forme gelée', () => {
  const registry = createAdapterRegistry()

  assert.deepEqual(registry.resolveTask(TASK), {
    operationId: OPERATION_ID,
    adapter: 'companion-runtime',
    action: 'precheck',
    leaseExpiresAt: '2030-01-15T12:00:00.000Z',
  })
  assert.deepEqual(registry.supported(), [{ adapter: 'companion-runtime', actions: ['precheck', 'refresh-daily-variables'] }])
})

test('resolveTask refuse tout adaptateur ou action non déclarés avant toute capacité locale', () => {
  const calls = []
  const registry = createAdapterRegistry({
    capabilities: {
      download: () => calls.push('download'),
      saveState: () => calls.push('saveState'),
      runPrivileged: () => calls.push('runPrivileged'),
    },
  })

  for (const task of [
    { ...TASK, adapter: 'servercom-release' },
    { ...TASK, action: 'apply' },
    { ...TASK, adapter: 'Shell Libre' },
    { ...TASK, action: 'rm -rf /' },
    { ...TASK, operationId: 'pas-un-uuid' },
    { ...TASK, lease: { expiresAt: 'demain' } },
    { ...TASK, lease: undefined },
    null,
    'companion-runtime',
  ]) {
    assert.throws(() => registry.resolveTask(task), (error) => {
      assert.equal(error.code, 'MLC_AGENT_ADAPTER_UNSUPPORTED')
      assert.equal(error.message, 'Adaptateur mlc-agent non supporté.')
      assert.doesNotMatch(String(error.stack), /servercom-release|Shell Libre|rm -rf/)
      return true
    })
  }
  assert.deepEqual(calls, [])
})

test('createAdapterRegistry refuse une déclaration d adaptateurs invalide', () => {
  for (const adapters of [
    [{ adapter: 'companion-runtime', actions: [] }],
    [{ adapter: 'Companion Runtime', actions: ['precheck'] }],
    [{ adapter: 'companion-runtime', actions: ['Precheck'] }],
    [{ adapter: 'companion-runtime', actions: ['precheck'], extra: true }],
    'companion-runtime',
  ]) {
    assert.throws(() => createAdapterRegistry({ adapters }), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })
  }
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

test('rebootEnabled ouvre l action reboot déclarée et la résout, désactivé il la refuse', () => {
  const disabled = createAdapterRegistry()
  assert.deepEqual(disabled.supported(), [{ adapter: 'companion-runtime', actions: ['precheck', 'refresh-daily-variables'] }])
  assert.throws(() => disabled.resolveTask(REBOOT_TASK), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })

  const enabled = createAdapterRegistry({ rebootEnabled: true, localDeviceId: REBOOT_TASK.reboot.deviceId })
  assert.deepEqual(enabled.supported(), [{ adapter: 'companion-runtime', actions: ['precheck', 'refresh-daily-variables', 'reboot'] }])
  assert.deepEqual(enabled.resolveTask(REBOOT_TASK), {
    operationId: OPERATION_ID,
    adapter: 'companion-runtime',
    action: 'reboot',
    leaseExpiresAt: '2030-01-15T12:00:00.000Z',
    reboot: {
      intentId: '33333333-3333-4333-8333-333333333333',
      deviceId: '44444444-4444-4444-8444-444444444444',
      executionNonce: 'nonce-execution-0001',
      expiresAt: '2030-01-15T11:59:00.000Z',
      targetDigest: 'b'.repeat(64),
    },
  })
})

test('l identité locale du registre lie la cible : sans identité ou sur une autre cible, reboot est refusé', () => {
  // Sans identité locale, le registre ne peut pas comparer : il reste fermé.
  assert.throws(
    () => createAdapterRegistry({ rebootEnabled: true }).resolveTask(REBOOT_TASK),
    { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' },
  )
  // Une intention adressée à un autre appareil n'est jamais résolue.
  assert.throws(
    () => createAdapterRegistry({ rebootEnabled: true, localDeviceId: '55555555-5555-4555-8555-555555555555' }).resolveTask(REBOOT_TASK),
    (error) => {
      assert.equal(error.code, 'MLC_AGENT_ADAPTER_UNSUPPORTED')
      assert.doesNotMatch(String(error.message), /55555555|44444444/)
      return true
    },
  )
  // L'action precheck reste disponible sans identité locale.
  const registry = createAdapterRegistry({ rebootEnabled: true })
  assert.equal(registry.resolveTask(TASK).action, 'precheck')
})

test('createAdapterRegistry refuse un rebootEnabled non booléen ou une identité locale mal formée', () => {
  for (const rebootEnabled of ['true', 1, null, {}]) {
    assert.throws(() => createAdapterRegistry({ rebootEnabled }), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })
  }
  for (const localDeviceId of ['pas-un-uuid', '', 42, {}]) {
    assert.throws(
      () => createAdapterRegistry({ rebootEnabled: true, localDeviceId }),
      { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' },
    )
  }
})
