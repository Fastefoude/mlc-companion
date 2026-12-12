import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentEventRetentionWorker } from '../src/agent-event-retention-worker.mjs'

test('le worker de rétention purge au démarrage puis chaque jour sans concurrence', async () => {
  const timers = []
  let purges = 0
  const worker = createAgentEventRetentionWorker({
    agentEventRepository: { purgeExpired: async () => { purges += 1 } },
    schedule(callback, delay) { const timer = { callback, delay }; timers.push(timer); return timer },
    cancel() {},
  })
  assert.equal(await worker.start(), true)
  assert.equal(purges, 1)
  assert.equal(timers[0].delay, 24 * 60 * 60 * 1000)
  await timers[0].callback()
  assert.equal(purges, 2)
  assert.equal(worker.stop(), true)
})
