import { createHash, randomUUID } from 'node:crypto'

const DAY_MS = 24 * 60 * 60 * 1_000
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

function projectionSha256(projection) {
  return createHash('sha256').update(JSON.stringify(projection)).digest('hex')
}

function nextDelay({ time, now }) {
  if (typeof time !== 'string' || !TIME_PATTERN.test(time)) throw new Error('config_projection_worker_invalid')
  const current = now()
  if (!(current instanceof Date) || Number.isNaN(current.getTime())) throw new Error('config_projection_worker_invalid')
  const [hours, minutes] = time.split(':').map(Number)
  const next = new Date(current)
  next.setHours(hours, minutes, 0, 0)
  if (next <= current) next.setDate(next.getDate() + 1)
  return next.getTime() - current.getTime()
}

export function createConfigProjectionWorker({
  enrollmentRepository,
  fingerprintRepository,
  configPullClient,
  auditLog,
  createId = randomUUID,
  schedule = setTimeout,
  cancel = clearTimeout,
  now = () => new Date(),
  time = '04:00',
  onError = () => {},
} = {}) {
  if (!enrollmentRepository || typeof enrollmentRepository.listConfigChannels !== 'function'
    || !fingerprintRepository || typeof fingerprintRepository.isReady !== 'function' || typeof fingerprintRepository.get !== 'function' || typeof fingerprintRepository.upsert !== 'function'
    || !configPullClient || typeof configPullClient.pull !== 'function'
    || !auditLog || typeof auditLog.append !== 'function'
    || typeof createId !== 'function' || typeof schedule !== 'function' || typeof cancel !== 'function'
    || typeof now !== 'function' || typeof onError !== 'function' || !TIME_PATTERN.test(time)) throw new Error('config_projection_worker_invalid')
  let started = false
  let running = false
  let timer = null
  async function audit(action, deviceId, result, metadataRedacted) {
    await auditLog.append({ id: createId(), correlationId: null, actorType: 'system', actorId: 'config-projection-worker', action, objectType: 'device', objectId: deviceId, result, metadataRedacted })
  }
  async function check(channelEntry) {
    const { deviceId, channel } = channelEntry
    const first = await configPullClient.pull(channel)
    if (!first.ok) { await audit('config.check_failed', deviceId, 'failure', { reason: first.reason }); return }
    const currentSha256 = projectionSha256(first.projection)
    const previous = await fingerprintRepository.get({ deviceId })
    if (previous && previous.projectionSha256 !== currentSha256) {
      await audit('config.divergence_detected', deviceId, 'success', { previousSha256: previous.projectionSha256, currentSha256 })
      const repull = await configPullClient.pull(channel)
      if (!repull.ok) { await audit('config.repull_failed', deviceId, 'failure', { reason: repull.reason }); return }
      await fingerprintRepository.upsert({ deviceId, projectionSha256: projectionSha256(repull.projection), diverged: true })
      return
    }
    await fingerprintRepository.upsert({ deviceId, projectionSha256: currentSha256, diverged: false })
    await audit('config.unchanged', deviceId, 'success', { projectionSha256: currentSha256 })
  }
  async function runOnce() {
    if (running) return null
    running = true
    try {
      const channels = await enrollmentRepository.listConfigChannels()
      for (const entry of channels) {
        try { await check(entry) } catch (error) { onError(error) }
      }
      return channels.length
    } catch (error) { onError(error); return null } finally { running = false }
  }
  function scheduleNext() {
    if (!started) return
    timer = schedule(async () => { timer = null; if (!started) return; await runOnce(); scheduleNext() }, nextDelay({ time, now }))
    timer?.unref?.()
  }
  return Object.freeze({
    async start() { if (started || !await fingerprintRepository.isReady()) return false; started = true; scheduleNext(); return true },
    stop() { if (!started) return false; started = false; if (timer !== null) { cancel(timer); timer = null }; return true },
    runOnce,
  })
}
