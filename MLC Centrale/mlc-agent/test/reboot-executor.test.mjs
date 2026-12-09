import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootExecutor } from '../src/reboot-executor.mjs'

const OPERATION_ID = '11111111-1111-4111-8111-111111111111'
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = '33333333-3333-4333-8333-333333333333'
const BOOT_ID = '3f1d2c4b-5a69-4e8f-9b7c-1d2e3f4a5b6c'
const EXPIRES_AT = '2030-01-15T12:00:00.000Z'
const CHECKED_AT = '2030-01-15T11:58:00.000Z'
const DIGEST = 'a'.repeat(64)

const REQUEST = Object.freeze({
  operationId: OPERATION_ID,
  intentId: INTENT_ID,
  deviceId: DEVICE_ID,
  executionNonce: 'nonce-execution-0001',
  expiresAt: EXPIRES_AT,
  targetDigest: DIGEST,
})

function helperOutput(overrides = {}) {
  return JSON.stringify({
    status: 'ok',
    operationId: OPERATION_ID,
    bootIdBefore: BOOT_ID,
    checkedAt: CHECKED_AT,
    ...overrides,
  })
}

function recorder({ stdout = helperOutput(), error = null } = {}) {
  const calls = []
  const exec = (file, args, options) => {
    calls.push({ file, args, options })
    if (error) return Promise.reject(error)
    return Promise.resolve({ stdout, stderr: '' })
  }
  return { exec, calls }
}

test('run appelle le helper reboot avec un argv figé, sans shell et avec une sortie bornée', async () => {
  const { exec, calls } = recorder()
  const executor = createRebootExecutor({ exec })

  assert.deepEqual(await executor.run(REQUEST), { status: 'accepted' })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, '/usr/local/sbin/mlc-agent-rebootctl.mjs')
  assert.deepEqual(calls[0].args, [
    'reboot',
    '--operation-id', OPERATION_ID,
    '--intent-id', INTENT_ID,
    '--expires-at', EXPIRES_AT,
    // La cible liée accompagne l'ordre jusqu'au helper root : deviceId et
    // digest de sélection ne sont plus perdus à la frontière.
    '--device-id', DEVICE_ID,
    '--target-digest', DIGEST,
  ])
  assert.equal(calls[0].options.shell, false)
  assert.equal(calls[0].options.timeout, 60_000)
  assert.equal(calls[0].options.maxBuffer, 16 * 1024)
  assert.equal(calls[0].options.env.PATH !== undefined, true)
  assert.equal(calls[0].args.includes('--no-block'), false)
  assert.equal(calls[0].args.some((value) => value.includes('systemctl')), false)
})

test('run refuse une requête non normalisée sans appeler le helper', async () => {
  const { exec, calls } = recorder()
  const executor = createRebootExecutor({ exec })

  for (const request of [
    null,
    { ...REQUEST, operationId: 'pas-un-uuid' },
    { ...REQUEST, intentId: undefined },
    { ...REQUEST, expiresAt: '2030-01-15' },
    { ...REQUEST, targetDigest: 'trop-court' },
    { ...REQUEST, executionNonce: '' },
    { ...REQUEST, extra: 'interdit' },
    { ...REQUEST, deviceId: 'pas-un-uuid' },
  ]) {
    await assert.rejects(executor.run(request), { code: 'MLC_AGENT_REBOOT_EXECUTOR_UNAVAILABLE' })
  }
  assert.deepEqual(calls, [])
})

test('run refuse un échec du helper sans propager de sortie brute', async () => {
  const { exec } = recorder({ error: Object.assign(new Error('boom'), { stderr: 'trace interne root' }) })
  const executor = createRebootExecutor({ exec })

  await assert.rejects(executor.run(REQUEST), (error) => {
    assert.equal(error.code, 'MLC_AGENT_REBOOT_EXECUTOR_UNAVAILABLE')
    assert.doesNotMatch(String(error.message), /trace interne root/)
    return true
  })
})

test('run refuse une sortie de helper non conforme : JSON invalide, clés en trop, statut, opération ou bootId', async () => {
  for (const stdout of [
    'pas du json',
    JSON.stringify({ status: 'ok', operationId: OPERATION_ID, bootIdBefore: BOOT_ID }),
    helperOutput({ extra: 'clé interdite' }),
    helperOutput({ status: 'refused' }),
    helperOutput({ operationId: INTENT_ID }),
    helperOutput({ bootIdBefore: 'pas-un-uuid' }),
    helperOutput({ checkedAt: 'hier' }),
    '',
  ]) {
    const { exec } = recorder({ stdout })
    const executor = createRebootExecutor({ exec })
    await assert.rejects(executor.run(REQUEST), { code: 'MLC_AGENT_REBOOT_EXECUTOR_UNAVAILABLE' })
  }
})

test('createRebootExecutor refuse une dépendance d exécution invalide', () => {
  for (const options of [
    { exec: null },
    { exec: 'exec' },
    { timeoutMs: 0 },
    { timeoutMs: 1.5 },
    { maxBuffer: -1 },
    { helperPath: '' },
    { helperPath: 'relatif/rebootctl.mjs' },
  ]) {
    assert.throws(() => createRebootExecutor(options), { code: 'MLC_AGENT_REBOOT_EXECUTOR_UNAVAILABLE' })
  }
})
