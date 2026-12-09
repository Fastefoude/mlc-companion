import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootIntentRepository } from '../src/reboot-intent-repository.mjs'

// Double transactionnel déterministe : il n'émule PAS PostgreSQL. Il reproduit
// uniquement le verrou de ligne du singleton `reboot_dispatch_gate`, BEGIN/COMMIT
// et les états des cibles, afin d'exercer la vraie logique `claim` du repository
// sous concurrence contrôlée. Aucun serveur PostgreSQL réel n'est contacté.

const NOW = new Date('2030-01-01T00:01:00.000Z')
const LIMIT = 4

function uuid(n) {
  const hex = n.toString(16).padStart(8, '0')
  return `${hex}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
}

function createTransactionalDouble({ devices, lockGate = true, expiresAtFor = () => '2030-01-01T00:05:00.000Z' }) {
  const gate = { held: false, waiters: [] }
  const intents = devices.map((deviceId, index) => ({
    intentId: uuid(100 + index),
    state: 'accepted',
    confirmedAt: '2030-01-01T00:00:00.000Z',
    expiresAt: expiresAtFor(index),
    targets: [{
      intentId: uuid(100 + index),
      deviceId,
      operationId: uuid(200 + index),
      executionNonce: `nonce-${index}-opaque-value`,
      targetDigest: 'a'.repeat(64),
      state: 'queued',
    }],
  }))
  const allTargets = () => intents.flatMap((intent) => intent.targets.map((target) => ({ intent, target })))
  const activeCount = () => allTargets().filter(({ target }) => ['claimed', 'dispatched', 'unconfirmed', 'execution-unknown'].includes(target.state)).length

  const acquire = () => {
    if (!gate.held) { gate.held = true; return Promise.resolve() }
    return new Promise((resolve) => gate.waiters.push(resolve))
  }
  const release = () => {
    const next = gate.waiters.shift()
    if (next) next()
    else gate.held = false
  }

  const createClient = () => {
    let holding = false
    return {
      async connect() {},
      async end() {},
      async query(sql, parameters = []) {
        const text = String(sql)
        if (text === 'BEGIN') return { rows: [] }
        if (text === 'COMMIT' || text === 'ROLLBACK') {
          if (holding) { holding = false; release() }
          return { rows: [] }
        }
        if (text.includes('SELECT singleton FROM reboot_dispatch_gate')) {
          if (!lockGate) return { rows: [{ singleton: true }] }
          await acquire()
          holding = true
          return { rows: [{ singleton: true }] }
        }
        if (text.includes('COUNT(*)::int AS active_count')) return { rows: [{ active_count: activeCount() }] }
        if (text.includes("target.state = 'queued'") && text.includes('SKIP LOCKED')) {
          const [deviceId, instant] = parameters
          const found = allTargets().find(({ intent, target }) => target.deviceId === deviceId
            && target.state === 'queued' && intent.state === 'accepted'
            && Date.parse(intent.expiresAt) > Date.parse(instant))
          if (!found) return { rows: [] }
          return { rows: [{
            intent_id: found.intent.intentId, device_id: found.target.deviceId, operation_id: found.target.operationId,
            execution_nonce: found.target.executionNonce, target_digest: found.target.targetDigest,
            expires_at: found.intent.expiresAt,
          }] }
        }
        if (text.includes("SET state = 'expired'")) {
          const [instant] = parameters
          for (const { intent, target } of allTargets()) {
            if (['queued', 'claimed', 'dispatched', 'unconfirmed', 'execution-unknown'].includes(target.state)
              && Date.parse(intent.expiresAt) <= Date.parse(instant)) target.state = 'expired'
          }
          return { rows: [] }
        }
        if (text.includes("SET state = 'claimed'")) {
          const [intentId, deviceId] = parameters
          const found = allTargets().find(({ intent, target }) => intent.intentId === intentId
            && target.deviceId === deviceId && target.state === 'queued')
          if (!found) return { rows: [] }
          found.target.state = 'claimed'
          return { rows: [] }
        }
        throw new Error(`requête non doublée: ${text}`)
      },
    }
  }
  return { createClient, intents, activeCount }
}

function repositoryOn(double) {
  return createRebootIntentRepository({ databaseUrl: 'postgresql://local.test/mlc', createClient: double.createClient })
}

test('sous concurrence contrôlée, le plafond global de 4 claims est respecté et aucun appareil n\u2019est servi deux fois', async () => {
  const devices = Array.from({ length: 6 }, (_, index) => uuid(index + 1))
  const double = createTransactionalDouble({ devices })
  const repository = repositoryOn(double)

  const results = await Promise.all(devices.map((deviceId) => repository.claim({ deviceId, now: NOW })))
  const claimed = results.filter((value) => value && !value.error)

  assert.equal(claimed.length, LIMIT)
  assert.equal(results.filter((value) => value === null).length, 2)
  assert.equal(new Set(claimed.map((value) => value.operationId)).size, LIMIT)
  assert.equal(double.activeCount(), LIMIT)
  assert.equal(double.intents.flatMap((intent) => intent.targets).filter((target) => target.state === 'claimed').length, LIMIT)
})

test('deux claims concurrents pour le même appareil produisent une seule enveloppe', async () => {
  const deviceId = uuid(1)
  const double = createTransactionalDouble({ devices: [deviceId] })
  const repository = repositoryOn(double)

  const [first, second] = await Promise.all([
    repository.claim({ deviceId, now: NOW }),
    repository.claim({ deviceId, now: NOW }),
  ])
  const claimed = [first, second].filter((value) => value && !value.error)
  assert.equal(claimed.length, 1)
  assert.equal(double.intents[0].targets[0].state, 'claimed')
})

test('contrôle négatif : sans le verrou du singleton, le double laisse dépasser le plafond (le test n\u2019est pas vide)', async () => {
  const devices = Array.from({ length: 6 }, (_, index) => uuid(index + 1))
  const double = createTransactionalDouble({ devices, lockGate: false })
  const repository = repositoryOn(double)
  const results = await Promise.all(devices.map((deviceId) => repository.claim({ deviceId, now: NOW })))
  assert.ok(results.filter((value) => value && !value.error).length > LIMIT,
    'sans sérialisation, la course doit produire plus de 4 claims')
})

test('le plafond se libère après expiration métier d\u2019un claim antérieur', async () => {
  const devices = Array.from({ length: LIMIT + 1 }, (_, index) => uuid(index + 1))
  const double = createTransactionalDouble({ devices })
  const repository = repositoryOn(double)

  const firstRound = await Promise.all(devices.slice(0, LIMIT).map((deviceId) => repository.claim({ deviceId, now: NOW })))
  assert.equal(firstRound.filter((value) => value && !value.error).length, LIMIT)

  // Cinquième appareil refusé au plafond : la transaction est relâchée.
  assert.equal(await repository.claim({ deviceId: devices[LIMIT], now: NOW }), null)

  // Après la fenêtre du TTL métier, tous les intents sont expirés : le claim
  // suivant ne produit aucune enveloppe, mais le nettoyage TTL élargi libère
  // les claims morts avant le comptage.
  const afterExpiry = new Date('2030-01-01T00:10:00.000Z')
  assert.equal(await repository.claim({ deviceId: devices[LIMIT], now: afterExpiry }), null)
  assert.equal(double.activeCount(), 0)
})

test('une cible claimed expirée est libérée au claim suivant et ne sature plus le plafond', async () => {
  // Quatre cibles meurent après claim (TTL 00:05) ; la cinquième reste vivante
  // jusqu'à 00:10. Le claim de la cinquième à 00:06 doit purger les mortes
  // puis obtenir son enveloppe, au lieu d'être refusé par un plafond saturé.
  const devices = Array.from({ length: LIMIT + 1 }, (_, index) => uuid(index + 1))
  const double = createTransactionalDouble({ devices, expiresAtFor: (index) => index < LIMIT ? '2030-01-01T00:05:00.000Z' : '2030-01-01T00:10:00.000Z' })
  const repository = repositoryOn(double)

  const firstRound = await Promise.all(devices.slice(0, LIMIT).map((deviceId) => repository.claim({ deviceId, now: NOW })))
  assert.equal(firstRound.filter((value) => value && !value.error).length, LIMIT)
  assert.equal(double.activeCount(), LIMIT)

  const envelope = await repository.claim({ deviceId: devices[LIMIT], now: new Date('2030-01-01T00:06:00.000Z') })
  assert.ok(envelope && !envelope.error, 'le claim suivant doit être servi après libération des cibles expirées')
  assert.equal(envelope.deviceId, devices[LIMIT])
  assert.equal(double.intents.slice(0, LIMIT).every((intent) => intent.targets[0].state === 'expired'), true)
  assert.equal(double.activeCount(), 1)
})
