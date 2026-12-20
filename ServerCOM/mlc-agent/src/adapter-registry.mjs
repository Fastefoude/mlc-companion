const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SLUG = /^[a-z][a-z0-9-]{0,63}$/
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/
const NONCE = /^[A-Za-z0-9_-]{16,160}$/
const DEFAULT_ADAPTERS = Object.freeze([Object.freeze({ adapter: 'companion-runtime', actions: Object.freeze(['precheck', 'refresh-daily-variables']) })])

function unsupported() { const error = new Error('Adaptateur mlc-agent non supporté.'); error.code = 'MLC_AGENT_ADAPTER_UNSUPPORTED'; return error }

function normalizeDeclarations(adapters) {
  if (!Array.isArray(adapters) || adapters.length === 0) throw unsupported()
  const normalized = []
  for (const entry of adapters) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).sort().join(',') !== 'actions,adapter' || typeof entry.adapter !== 'string' || !SLUG.test(entry.adapter) || !Array.isArray(entry.actions) || entry.actions.length === 0 || entry.actions.some((action) => typeof action !== 'string' || !SLUG.test(action))) throw unsupported()
    normalized.push(Object.freeze({ adapter: entry.adapter, actions: Object.freeze([...new Set(entry.actions)]) }))
  }
  return Object.freeze(normalized)
}

/**
 * Le registre porte l'identité locale de l'agent : une intention reboot dont
 * le `deviceId` ne correspond pas à cette identité n'est jamais résolue, donc
 * jamais persistée ni exécutée. Sans identité locale, reboot reste fermé.
 */
function rebootPayload(task, localDeviceId) {
  const reboot = task.reboot
  if (!localDeviceId || !UUID.test(localDeviceId)) throw unsupported()
  if (!reboot || typeof reboot !== 'object' || Array.isArray(reboot) || Object.keys(reboot).sort().join(',') !== 'deviceId,executionNonce,expiresAt,intentId,targetDigest' || !UUID.test(reboot.intentId) || !UUID.test(reboot.deviceId) || reboot.deviceId !== localDeviceId || !NONCE.test(reboot.executionNonce) || !ISO_UTC.test(reboot.expiresAt) || Number.isNaN(Date.parse(reboot.expiresAt)) || !DIGEST.test(reboot.targetDigest)) throw unsupported()
  return Object.freeze({ intentId: reboot.intentId, deviceId: reboot.deviceId, executionNonce: reboot.executionNonce, expiresAt: reboot.expiresAt, targetDigest: reboot.targetDigest })
}

function refreshPayload(task, localDeviceId) {
  const refresh = task.refresh
  if (!localDeviceId || !UUID.test(localDeviceId) || !refresh || typeof refresh !== 'object' || Array.isArray(refresh)
    || Object.keys(refresh).sort().join(',') !== 'deviceId,expiresAt,requestId' || !UUID.test(refresh.requestId)
    || !UUID.test(refresh.deviceId) || refresh.deviceId !== localDeviceId || !ISO_UTC.test(refresh.expiresAt) || Number.isNaN(Date.parse(refresh.expiresAt))) throw unsupported()
  return Object.freeze({ requestId: refresh.requestId, deviceId: refresh.deviceId, expiresAt: refresh.expiresAt })
}

export function createAdapterRegistry({ adapters = DEFAULT_ADAPTERS, rebootEnabled = false, localDeviceId = null } = {}) {
  if (typeof rebootEnabled !== 'boolean') throw unsupported()
  if (localDeviceId !== null && (typeof localDeviceId !== 'string' || !UUID.test(localDeviceId))) throw unsupported()
  const declarations = normalizeDeclarations(rebootEnabled ? adapters.map((entry) => entry.adapter === 'companion-runtime' ? { adapter: entry.adapter, actions: [...entry.actions, 'reboot'] } : entry) : adapters)
  const allowed = new Map(declarations.map((entry) => [entry.adapter, new Set(entry.actions)]))
  return Object.freeze({
    supported() { return declarations.map((entry) => ({ adapter: entry.adapter, actions: [...entry.actions] })) },
    resolveTask(task) {
      if (!task || typeof task !== 'object' || Array.isArray(task)) throw unsupported()
      const isReboot = task.action === 'reboot'
      const isRefresh = task.action === 'refresh-daily-variables'
      if (Object.keys(task).sort().join(',') !== (isReboot ? 'action,adapter,lease,operationId,reboot' : isRefresh ? 'action,adapter,lease,operationId,refresh' : 'action,adapter,lease,operationId')) throw unsupported()
      const { operationId, adapter, action, lease } = task
      if (typeof operationId !== 'string' || !UUID.test(operationId) || typeof adapter !== 'string' || !allowed.has(adapter) || typeof action !== 'string' || !allowed.get(adapter).has(action) || !lease || typeof lease !== 'object' || Array.isArray(lease) || Object.keys(lease).join(',') !== 'expiresAt' || typeof lease.expiresAt !== 'string' || !ISO_UTC.test(lease.expiresAt) || Number.isNaN(Date.parse(lease.expiresAt))) throw unsupported()
      return Object.freeze({ operationId, adapter, action, leaseExpiresAt: lease.expiresAt, ...(isReboot ? { reboot: rebootPayload(task, localDeviceId) } : isRefresh ? { refresh: refreshPayload(task, localDeviceId) } : {}) })
    },
  })
}