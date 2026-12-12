import test from 'node:test'
import assert from 'node:assert/strict'
import { createConfigProjectionWorker } from '../src/config-projection-worker.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const channel = { baseUrl: 'http://192.168.1.50:3000', token: 'a'.repeat(64) }
const projection = {
  schemaVersion: 1,
  revision: 'b'.repeat(64),
  configuration: { enabled: true, central: { baseUrl: 'https://mlc-central.example.invalid' }, device: { publicId: 'mlc-device-001' } },
}

test('le contrôle quotidien compare seulement sha256, audite une divergence et re-pull une fois', async () => {
  const calls = []
  const audits = []
  const worker = createConfigProjectionWorker({
    enrollmentRepository: { listConfigChannels: async () => [{ deviceId: DEVICE_ID, channel }] },
    fingerprintRepository: {
      isReady: async () => true,
      get: async () => ({ projectionSha256: 'c'.repeat(64) }),
      upsert: async (input) => calls.push({ kind: 'upsert', input }),
    },
    configPullClient: { pull: async () => { calls.push({ kind: 'pull' }); return { ok: true, projection } } },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => '22222222-2222-4222-8222-222222222222',
    schedule: () => ({ id: 'timer' }),
    cancel: () => {},
  })

  await worker.runOnce()

  assert.equal(calls.filter((call) => call.kind === 'pull').length, 2)
  assert.equal(calls.filter((call) => call.kind === 'upsert').length, 1)
  assert.deepEqual(audits.map((entry) => entry.action), ['config.divergence_detected'])
  assert.doesNotMatch(JSON.stringify({ calls, audits }), /token|secret|credential|password/i)
})

test('le worker interne planifie la prochaine exécution à l heure locale configurée et s arrête proprement', async () => {
  const timers = []
  const worker = createConfigProjectionWorker({
    enrollmentRepository: { listConfigChannels: async () => [] },
    fingerprintRepository: { isReady: async () => true, get: async () => null, upsert: async () => {} },
    configPullClient: { pull: async () => ({ ok: false, reason: 'servercom_indisponible' }) },
    auditLog: { append: async () => {} },
    schedule(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer },
    cancel(timer) { timer.cancelled = true },
    now: () => new Date('2026-12-12T03:00:00.000Z'),
    time: '05:00',
  })

  assert.equal(await worker.start(), true)
  assert.equal(timers.length, 1)
  assert.equal(timers[0].delay, 60 * 60 * 1_000)
  assert.equal(worker.stop(), true)
  assert.equal(timers[0].cancelled, true)
})
