export const MAX_AGENT_POLL_WAIT_MS = 25_000

function validateWaitMs(waitMs, maximumWaitMs) {
  if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > maximumWaitMs) {
    throw new Error(`waitMs doit être un entier entre 0 et ${maximumWaitMs}.`)
  }
}

function validateDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || deviceId.length === 0 || deviceId.length > 64) {
    throw new Error('deviceId doit contenir entre 1 et 64 caractères.')
  }
}

function defaultDelay(waitMs, { signal } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (aborted) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
      resolve(aborted)
    }
    const onAbort = () => finish(true)
    const timeout = setTimeout(() => finish(false), waitMs)
    if (signal?.aborted) {
      finish(true)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function createAgentPollWaiter({
  maximumWaitMs = MAX_AGENT_POLL_WAIT_MS,
  delay = defaultDelay,
} = {}) {
  if (!Number.isInteger(maximumWaitMs) || maximumWaitMs <= 0 || maximumWaitMs > MAX_AGENT_POLL_WAIT_MS) {
    throw new Error(`maximumWaitMs doit être un entier entre 1 et ${MAX_AGENT_POLL_WAIT_MS}.`)
  }
  if (typeof delay !== 'function') throw new Error('delay doit être une fonction.')

  const waitingByDeviceId = new Map()

  async function wait({ deviceId, waitMs = maximumWaitMs, signal } = {}) {
    validateDeviceId(deviceId)
    validateWaitMs(waitMs, maximumWaitMs)

    const delayController = new AbortController()
    let woken = false
    let externallyAborted = false
    const wake = () => {
      woken = true
      delayController.abort()
    }
    const waiting = waitingByDeviceId.get(deviceId) ?? new Set()
    waiting.add(wake)
    waitingByDeviceId.set(deviceId, waiting)
    const abort = () => {
      externallyAborted = true
      delayController.abort()
    }
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })

    try {
      const delayAborted = await delay(waitMs, { signal: delayController.signal })
      return Object.freeze({ waitMs, aborted: externallyAborted || (Boolean(delayAborted) && !woken), woken })
    } finally {
      signal?.removeEventListener('abort', abort)
      waiting.delete(wake)
      if (waiting.size === 0) waitingByDeviceId.delete(deviceId)
    }
  }

  function wake(deviceId) {
    validateDeviceId(deviceId)
    const waiting = waitingByDeviceId.get(deviceId)
    if (!waiting) return 0
    const callbacks = [...waiting]
    for (const callback of callbacks) callback()
    return callbacks.length
  }

  return Object.freeze({ maximumWaitMs, wait, wake })
}