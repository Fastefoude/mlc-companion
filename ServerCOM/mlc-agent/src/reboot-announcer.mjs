// Annonce sérialisée : chaque tentative redétecte la destination ; une réponse
// retardée peut temporairement gagner côté Centrale, la réannonce converge.
export function createRebootAnnouncer({ detect, send, timers = globalThis, intervalMs = 30_000, retryMs = 5_000, onFailure = () => {} } = {}) {
  if (typeof detect !== 'function' || typeof send !== 'function' || typeof onFailure !== 'function'
    || typeof timers?.setTimeout !== 'function' || typeof timers?.clearTimeout !== 'function'
    || !Number.isInteger(intervalMs) || intervalMs < 1 || !Number.isInteger(retryMs) || retryMs < 1) throw new TypeError('Annonce invalide')
  let running = false
  let generation = 0
  let inFlight = false
  let idleWaiters = []
  let timer = null
  function schedule(delay) {
    if (!running || inFlight || timer !== null) return
    timer = timers.setTimeout(async () => {
      timer = null
      if (!running || inFlight) return
      inFlight = true
      let failed = false
      const attemptGeneration = generation
      try {
        const address = await detect()
        if (running && generation === attemptGeneration) await send(address)
      } catch {
        failed = true
        try { onFailure() } catch { /* Le diagnostic ne doit pas arrêter les tentatives. */ }
      }
      finally {
        inFlight = false
        for (const resolve of idleWaiters.splice(0)) resolve()
        schedule(failed ? retryMs : intervalMs)
      }
    }, delay)
    timer?.unref?.()
  }
  return Object.freeze({
    start() { if (running) return; running = true; schedule(0) },
    stop() {
      running = false
      generation += 1
      if (timer !== null) timers.clearTimeout(timer)
      timer = null
      return inFlight ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve()
    },
  })
}
