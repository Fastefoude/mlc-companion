import test from 'node:test'
import assert from 'node:assert/strict'
import { createLeaseExpiryWorker } from '../src/lease-expiry-worker.mjs'

function createScheduler() {
  const scheduled = []
  const cancelled = []
  return {
    scheduled,
    cancelled,
    schedule(callback, delay) {
      const handle = { callback, delay }
      scheduled.push(handle)
      return handle
    },
    cancel(handle) {
      cancelled.push(handle)
    },
  }
}

test('le worker expire immédiatement puis planifie les balayages suivants sans chevauchement', async () => {
  const scheduler = createScheduler()
  const calls = []
  const worker = createLeaseExpiryWorker({
    operationRepository: {
      expireLeases: async () => {
        calls.push('expire')
        return []
      },
    },
    intervalMilliseconds: 5_000,
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
  })

  await worker.start()
  assert.deepEqual(calls, ['expire'])
  assert.equal(scheduler.scheduled.length, 1)
  assert.equal(scheduler.scheduled[0].delay, 5_000)

  await scheduler.scheduled[0].callback()
  assert.deepEqual(calls, ['expire', 'expire'])
  assert.equal(scheduler.scheduled.length, 2)

  worker.stop()
  assert.deepEqual(scheduler.cancelled, [scheduler.scheduled[1]])
})

test('le worker signale un échec et continue à planifier les balayages', async () => {
  const scheduler = createScheduler()
  const errors = []
  const failure = new Error('PostgreSQL temporairement indisponible')
  const worker = createLeaseExpiryWorker({
    operationRepository: { expireLeases: async () => { throw failure } },
    intervalMilliseconds: 5_000,
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    onError: (error) => errors.push(error),
  })

  await worker.start()
  assert.deepEqual(errors, [failure])
  assert.equal(scheduler.scheduled.length, 1)
})

test('runOnce ne lance pas un second balayage tant que le précédent est actif', async () => {
  let release
  let calls = 0
  const worker = createLeaseExpiryWorker({
    operationRepository: {
      expireLeases: async () => {
        calls += 1
        await new Promise((resolve) => { release = resolve })
        return []
      },
    },
    intervalMilliseconds: 5_000,
    schedule: () => ({ timer: true }),
    cancel: () => {},
  })

  const first = worker.runOnce()
  const second = await worker.runOnce()
  assert.equal(second, null)
  assert.equal(calls, 1)

  release()
  await first
  assert.equal(calls, 1)
})

test('le worker refuse un intervalle ou un repository hors contrat', () => {
  assert.throws(
    () => createLeaseExpiryWorker({ operationRepository: {}, intervalMilliseconds: 5_000 }),
    /expireLeases/,
  )
  assert.throws(
    () => createLeaseExpiryWorker({ operationRepository: { expireLeases: async () => [] }, intervalMilliseconds: 0 }),
    /intervalMilliseconds/,
  )
})
