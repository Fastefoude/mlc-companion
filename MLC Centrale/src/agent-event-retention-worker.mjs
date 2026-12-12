const DAILY_MILLISECONDS = 24 * 60 * 60 * 1_000

export function createAgentEventRetentionWorker({
  agentEventRepository,
  schedule = setTimeout,
  cancel = clearTimeout,
  onError = () => {},
} = {}) {
  if (!agentEventRepository || typeof agentEventRepository.purgeExpired !== 'function' || typeof schedule !== 'function' || typeof cancel !== 'function' || typeof onError !== 'function') throw new Error('Dépendances de rétention des événements agent invalides.')
  let started = false
  let timer = null
  let running = false
  async function runOnce() {
    if (running) return null
    running = true
    try { return await agentEventRepository.purgeExpired() } catch (error) { onError(error); return null } finally { running = false }
  }
  function scheduleNext() {
    if (!started) return
    timer = schedule(async () => { timer = null; if (!started) return; await runOnce(); scheduleNext() }, DAILY_MILLISECONDS)
  }
  return Object.freeze({
    async start() { if (started) return false; started = true; await runOnce(); scheduleNext(); return true },
    stop() { if (!started) return false; started = false; if (timer !== null) { cancel(timer); timer = null }; return true },
    runOnce,
  })
}
