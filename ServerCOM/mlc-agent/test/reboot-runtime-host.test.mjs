import test from 'node:test'
import assert from 'node:assert/strict'
import { createMlcAgentRuntime } from '../src/runtime.mjs'

test('le runtime annonce l’IP source valide au démarrage puis après changement', async () => {
  const queued = []
  const sent = []
  let address = '10.0.0.2'
  const runtime = createMlcAgentRuntime({
    configuration: { enabled: true, rebootEnabled: false, central: { baseUrl: 'https://central.invalid' }, device: null },
    bootstrapExists: () => false,
    createLoop: () => ({ async runOnce() {} }),
    createTelemetry: () => ({ async publish() {}, async announceRebootDestination({ host }) { sent.push(host) } }),
    determineSourceAddress: async ({ destination }) => { assert.equal(destination, 'central.invalid'); return address },
    createRealtimePuller: () => ({ async pull() {} }),
    timers: { setTimeout(fn, delay) { const item = { fn, delay }; queued.push(item); return item }, clearTimeout(item) { const i = queued.indexOf(item); if (i >= 0) queued.splice(i, 1) } },
    logger: { info() {} },
  })
  await runtime.start()
  await queued.shift().fn()
  assert.deepEqual(sent, ['10.0.0.2'])
  address = '10.0.0.3'
  const announce = queued.find(item => item.delay === 30000)
  assert.ok(announce)
  queued.splice(queued.indexOf(announce), 1)
  await announce.fn()
  assert.deepEqual(sent, ['10.0.0.2', '10.0.0.3'])
  await runtime.stop()
})

test('aucune annonce d’une adresse invalide ; le réessai redétecte après retour réseau', async () => {
  const queued = []
  const sent = []
  let address = '127.0.0.1'
  const runtime = createMlcAgentRuntime({
    configuration: { enabled: true, rebootEnabled: false, central: { baseUrl: 'https://central.invalid' }, device: null },
    bootstrapExists: () => false,
    createLoop: () => ({ async runOnce() {} }),
    createTelemetry: () => ({ async publish() {}, async announceRebootDestination({ host }) { sent.push(host) } }),
    determineSourceAddress: async () => address,
    createRealtimePuller: () => ({ async pull() {} }),
    timers: { setTimeout(fn, delay) { const item = { fn, delay }; queued.push(item); return item }, clearTimeout(item) { const i = queued.indexOf(item); if (i >= 0) queued.splice(i, 1) } },
    logger: { info() {} },
  })
  await runtime.start()
  await queued.shift().fn()
  assert.deepEqual(sent, [])
  const retry = queued.find(item => item.delay === 5000)
  assert.ok(retry)
  address = '10.0.0.4'
  queued.splice(queued.indexOf(retry), 1)
  await retry.fn()
  assert.deepEqual(sent, ['10.0.0.4'])
  await runtime.stop()
})
