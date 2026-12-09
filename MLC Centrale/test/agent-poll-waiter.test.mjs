import test from 'node:test'
import assert from 'node:assert/strict'
import { createAgentPollWaiter } from '../src/agent-poll-waiter.mjs'

test('borne le délai du poll entre zéro et 25 secondes', async () => {
  const delays = []
  const waiter = createAgentPollWaiter({
    delay: async (waitMs) => { delays.push(waitMs); return false },
  })

  assert.deepEqual(await waiter.wait({ deviceId: 'device-a', waitMs: 0 }), { waitMs: 0, aborted: false, woken: false })
  assert.deepEqual(await waiter.wait({ deviceId: 'device-a', waitMs: 25_000 }), { waitMs: 25_000, aborted: false, woken: false })
  assert.deepEqual(delays, [0, 25_000])

  await assert.rejects(waiter.wait({ deviceId: 'device-a', waitMs: 25_001 }), /waitMs/)
  await assert.rejects(waiter.wait({ deviceId: 'device-a', waitMs: 1.5 }), /waitMs/)
})

test('propage une annulation de connexion sans produire de tâche', async () => {
  const waiter = createAgentPollWaiter({
    delay: async () => true,
  })

  assert.deepEqual(await waiter.wait({ deviceId: 'device-a', waitMs: 10 }), { waitMs: 10, aborted: true, woken: false })
})

test('réveille seulement les polls en attente de l appareil ciblé et retire les attentes résolues', async () => {
  const waiter = createAgentPollWaiter()
  const first = waiter.wait({ deviceId: 'device-a', waitMs: 25_000 })
  const second = waiter.wait({ deviceId: 'device-b', waitMs: 25_000 })

  assert.equal(waiter.wake('device-a'), 1)
  assert.deepEqual(await first, { waitMs: 25_000, aborted: false, woken: true })
  assert.equal(waiter.wake('device-a'), 0)

  assert.equal(waiter.wake('device-b'), 1)
  assert.deepEqual(await second, { waitMs: 25_000, aborted: false, woken: true })
})
