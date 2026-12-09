import { createOperationStateStore } from './operation-state-store.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRIVILEGED_STATES = Object.freeze(new Set([
  'awaiting-privileged-action',
  'execution-unknown',
  'dispatched',
  'installing',
  'restarting',
  'verifying-result',
]))
const STAGING_STATES = Object.freeze(new Set(['claimed', 'staging', 'verified']))
const TERMINAL_STATES = Object.freeze(new Set(['done', 'failed', 'stopped-lease-lost']))

function unavailable() {
  const error = new Error('État d’opération mlc-agent indisponible.')
  error.code = 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE'
  return error
}

export function createOperationResumer({
  stateStore = createOperationStateStore(),
  loadState,
  now = () => new Date(),
} = {}) {
  const readState = typeof loadState === 'function'
    ? loadState
    : (stateStore && typeof stateStore.load === 'function' ? (operationId) => stateStore.load(operationId) : null)
  if (typeof readState !== 'function' || typeof now !== 'function') throw unavailable()

  return Object.freeze({
    async resume({ operationId } = {}) {
      if (typeof operationId !== 'string' || !UUID.test(operationId)) throw unavailable()
      const stored = await readState(operationId)
      if (!stored) return Object.freeze({ action: 'idle' })

      const currentTime = now()
      if (!(currentTime instanceof Date) || Number.isNaN(currentTime.getTime())) throw unavailable()
      // Un reboot ne reprend jamais une exécution : son TTL métier est la
      // frontière effective, distincte de la lease de transport.
      const expiresAt = Date.parse(stored.kind === 'reboot' ? stored.expiresAt : stored.leaseExpiresAt)
      if (Number.isNaN(expiresAt)) throw unavailable()

      if (TERMINAL_STATES.has(stored.state)) {
        return Object.freeze({ action: 'idle', state: stored.state, operationId })
      }
      if (expiresAt <= currentTime.getTime()) {
        return Object.freeze({ action: 'stop', reason: 'lease-expired', state: stored.state, operationId })
      }
      if (PRIVILEGED_STATES.has(stored.state)) {
        return Object.freeze({ action: 'require-operator-decision', state: stored.state, operationId })
      }
      if (STAGING_STATES.has(stored.state)) {
        return Object.freeze({ action: 'require-operator-decision', state: stored.state, operationId })
      }
      throw unavailable()
    },
  })
}
