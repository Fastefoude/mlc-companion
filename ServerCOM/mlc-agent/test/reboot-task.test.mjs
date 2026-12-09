import test from 'node:test'
import assert from 'node:assert/strict'
import { validateRebootTask } from '../src/reboot-task.mjs'

const TASK = Object.freeze({
  operationId: '11111111-1111-4111-8111-111111111111',
  lease: { expiresAt: '2030-01-01T00:00:30.000Z' },
  adapter: 'companion-runtime', action: 'reboot',
  reboot: {
    intentId: '22222222-2222-4222-8222-222222222222',
    deviceId: '33333333-3333-4333-8333-333333333333',
    executionNonce: 'nonce-opaque-test-value',
    expiresAt: '2030-01-01T00:05:00.000Z', targetDigest: 'a'.repeat(64),
  },
})

test('enveloppe reboot fermée est refusée tant que les conditions runtime ne sont pas établies', () => {
  assert.throws(() => validateRebootTask(TASK, { enabled: false }), { code: 'MLC_AGENT_REBOOT_DISABLED' })
})

test('enveloppe reboot refuse expiration, mauvaise cible et champs inconnus avant toute frontière privilégiée', () => {
  assert.throws(() => validateRebootTask({ ...TASK, reboot: { ...TASK.reboot, deviceId: '44444444-4444-4444-8444-444444444444' } }, { enabled: true, deviceId: TASK.reboot.deviceId, now: () => new Date('2030-01-01T00:00:00.000Z') }), { code: 'MLC_AGENT_REBOOT_UNAVAILABLE' })
  assert.throws(() => validateRebootTask({ ...TASK, reboot: { ...TASK.reboot, extra: true } }, { enabled: true, deviceId: TASK.reboot.deviceId, now: () => new Date('2030-01-01T00:00:00.000Z') }), { code: 'MLC_AGENT_REBOOT_UNAVAILABLE' })
  assert.throws(() => validateRebootTask(TASK, { enabled: true, deviceId: TASK.reboot.deviceId, now: () => new Date('2030-01-01T00:05:00.000Z') }), { code: 'MLC_AGENT_REBOOT_EXPIRED' })
})
