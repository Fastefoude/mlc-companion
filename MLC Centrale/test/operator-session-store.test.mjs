import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperatorSessionStore } from '../src/operator-session-store.mjs'

test('une session stocke seulement le hash du jeton et expire après le délai configuré', () => {
  let currentTime = 1_000
  const store = createOperatorSessionStore({
    ttlMilliseconds: 5_000,
    now: () => currentTime,
  })

  const token = store.create({ login: 'operator', role: 'administrator' })
  const tokenHash = store.hashToken(token)

  assert.notEqual(token, tokenHash)
  assert.deepEqual(store.validate(token), {
    valid: true,
    login: 'operator',
    role: 'administrator',
  })

  currentTime += 5_001
  assert.deepEqual(store.validate(token), { valid: false, reason: 'expired' })
  assert.deepEqual(store.validate(token), { valid: false, reason: 'unknown' })
})

test('une session peut être révoquée explicitement', () => {
  const store = createOperatorSessionStore()
  const token = store.create({ login: 'operator', role: 'operator' })

  store.revoke(token)

  assert.deepEqual(store.validate(token), { valid: false, reason: 'unknown' })
})
