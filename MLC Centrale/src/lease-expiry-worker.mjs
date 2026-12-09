function requireWorkerRepository(operationRepository) {
  if (!operationRepository || typeof operationRepository.expireLeases !== 'function') {
    throw new Error('operationRepository.expireLeases est requis.')
  }
}

function requireInterval(intervalMilliseconds) {
  if (!Number.isInteger(intervalMilliseconds) || intervalMilliseconds < 1) {
    throw new Error('intervalMilliseconds doit être un entier strictement positif.')
  }
}

export function createLeaseExpiryWorker({
  operationRepository,
  intervalMilliseconds,
  schedule = setTimeout,
  cancel = clearTimeout,
  onError = (error) => console.error('Échec du worker d’expiration des leases.', error),
} = {}) {
  requireWorkerRepository(operationRepository)
  requireInterval(intervalMilliseconds)
  if (typeof schedule !== 'function' || typeof cancel !== 'function' || typeof onError !== 'function') {
    throw new Error('Les dépendances du worker sont invalides.')
  }

  let started = false
  let timer = null
  let running = false

  async function runOnce() {
    if (running) return null
    running = true
    try {
      return await operationRepository.expireLeases()
    } catch (error) {
      onError(error)
      return null
    } finally {
      running = false
    }
  }

  function scheduleNext() {
    if (!started) return
    timer = schedule(async () => {
      timer = null
      if (!started) return
      await runOnce()
      scheduleNext()
    }, intervalMilliseconds)
  }

  return Object.freeze({
    async start() {
      if (started) return false
      started = true
      await runOnce()
      scheduleNext()
      return true
    },

    stop() {
      if (!started) return false
      started = false
      if (timer !== null) {
        cancel(timer)
        timer = null
      }
      return true
    },

    runOnce,
  })
}
