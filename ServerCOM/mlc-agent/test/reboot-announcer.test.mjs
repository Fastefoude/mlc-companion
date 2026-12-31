import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootAnnouncer } from '../src/reboot-announcer.mjs'

test('démarrage, indisponibilité puis reprise, réannonce et une seule requête en vol', async () => {
  const timers = []
  const requests = []
  let available = false
  let resolveSend
  const announcer = createRebootAnnouncer({
    detect: async () => { if (!available) throw Error('indisponible'); return 'http://10.0.0.5:3000' },
    send: async (url) => { requests.push(url); await new Promise((resolve) => { resolveSend = resolve }) },
    timers: { setTimeout(fn) { timers.push(fn); return fn }, clearTimeout() {} }, intervalMs: 100, retryMs: 10,
  })
  announcer.start()
  await timers.shift()()
  assert.deepEqual(requests, [])
  available = true
  const inFlight = timers.shift()()
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(requests, ['http://10.0.0.5:3000'])
  assert.equal(timers.length, 0)
  resolveSend(); await inFlight
  assert.equal(timers.length, 1)
  const second = timers.shift()()
  await Promise.resolve(); await Promise.resolve()
  assert.equal(requests.length, 2)
  resolveSend(); await second
  announcer.stop()
})

test('arrêt pendant la détection : aucune annonce périmée après arrêt', async () => {
  const timers = []
  let finishDetection
  const sent = []
  const announcer = createRebootAnnouncer({
    detect: () => new Promise(resolve => { finishDetection = resolve }),
    send: async value => { sent.push(value) },
    timers: { setTimeout(fn) { timers.push(fn); return fn }, clearTimeout() {} },
  })
  announcer.start()
  const pending = timers.shift()()
  announcer.stop()
  finishDetection('http://10.0.0.5:3000')
  await pending
  assert.deepEqual(sent, [])
})

test('arrêt et reprise pendant une détection : seule la nouvelle génération annonce', async () => {
  const timers = []
  let finishDetection
  const sent = []
  let calls = 0
  const announcer = createRebootAnnouncer({
    detect: () => ++calls === 1 ? new Promise(resolve => { finishDetection = resolve }) : Promise.resolve('http://10.0.0.6:3000'),
    send: async value => { sent.push(value) },
    timers: { setTimeout(fn) { timers.push(fn); return fn }, clearTimeout() {} }, intervalMs: 100,
  })
  announcer.start()
  const pending = timers.shift()()
  announcer.stop()
  announcer.start()
  finishDetection('http://10.0.0.5:3000')
  await pending
  assert.deepEqual(sent, [])
  await timers.shift()()
  assert.deepEqual(sent, ['http://10.0.0.6:3000'])
  announcer.stop()
})

test('la reprise continue si le diagnostic de l’échec lui-même échoue', async () => {
  const timers = []
  const sent = []
  let available = false
  const announcer = createRebootAnnouncer({
    detect: async () => { if (!available) throw Error('réseau'); return 'http://10.0.0.5:3000' },
    send: async value => { sent.push(value) },
    onFailure: () => { throw Error('diagnostic indisponible') },
    timers: { setTimeout(fn) { timers.push(fn); return fn }, clearTimeout() {} }, retryMs: 10,
  })
  announcer.start()
  await timers.shift()()
  available = true
  await timers.shift()()
  assert.deepEqual(sent, ['http://10.0.0.5:3000'])
  announcer.stop()
})

test('échec de Centrale : nouvelle détection et reprise sans faux succès', async () => {
  const timers = []
  const attempts = []
  let address = 'http://10.0.0.5:3000'
  let failures = 0
  const announcer = createRebootAnnouncer({
    detect: async () => address,
    send: async value => { attempts.push(value); if (attempts.length === 1) throw Error('Centrale indisponible') },
    onFailure: () => { failures++ },
    timers: { setTimeout(fn, delay) { timers.push({ fn, delay }); return fn }, clearTimeout() {} },
    intervalMs: 100, retryMs: 10,
  })
  announcer.start()
  await timers.shift().fn()
  assert.equal(failures, 1)
  assert.equal(timers[0].delay, 10)
  address = 'http://10.0.0.6:3000'
  await timers.shift().fn()
  assert.deepEqual(attempts, ['http://10.0.0.5:3000', 'http://10.0.0.6:3000'])
  assert.equal(failures, 1)
  assert.equal(timers[0].delay, 100)
  announcer.stop()
})

test('ordre inversé : la réannonce courante rétablit la destination sans redémarrage', async () => {
  const timers = []
  const channels = new Map([['A', 'http://10.0.0.1:3000'], ['B', 'http://10.0.0.9:3000']])
  let current = 'http://10.0.0.2:3000'
  const announcer = createRebootAnnouncer({
    detect: async () => current,
    send: async (baseUrl) => { channels.set('A', baseUrl) },
    timers: { setTimeout(fn) { timers.push(fn); return fn }, clearTimeout() {} }, intervalMs: 100, retryMs: 10,
  })
  announcer.start(); await timers.shift()()
  assert.equal(channels.get('A'), current)
  channels.set('A', 'http://10.0.0.1:3000') // livraison retardée d'une annonce plus ancienne
  await timers.shift()()
  assert.equal(channels.get('A'), current)
  assert.equal(channels.get('B'), 'http://10.0.0.9:3000')
  current = 'http://10.0.0.3:3001'
  await timers.shift()()
  assert.equal(channels.get('A'), current)
  announcer.stop()
})
