const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIGEST = /^[0-9a-f]{64}$/

function failure(code) { const error = new Error('Tâche reboot agent indisponible.'); error.code = code; return error }
export function validateRebootTask(task, { enabled = false, deviceId = null, now = () => new Date() } = {}) {
  if (!enabled) throw failure('MLC_AGENT_REBOOT_DISABLED')
  if (!task || typeof task !== 'object' || Object.keys(task).sort().join(',') !== 'action,adapter,lease,operationId,reboot' || task.action !== 'reboot' || task.adapter !== 'companion-runtime' || !UUID.test(task.operationId)) throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
  const reboot = task.reboot
  if (!reboot || typeof reboot !== 'object' || Object.keys(reboot).sort().join(',') !== 'deviceId,executionNonce,expiresAt,intentId,targetDigest' || !UUID.test(reboot.intentId) || !UUID.test(reboot.deviceId) || reboot.deviceId !== deviceId || typeof reboot.executionNonce !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(reboot.executionNonce) || !ISO_UTC.test(reboot.expiresAt) || !DIGEST.test(reboot.targetDigest)) throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
  const reference = now(); const expiration = new Date(reboot.expiresAt)
  if (!(reference instanceof Date) || Number.isNaN(reference.getTime()) || Number.isNaN(expiration.getTime())) throw failure('MLC_AGENT_REBOOT_UNAVAILABLE')
  if (expiration.getTime() <= reference.getTime()) throw failure('MLC_AGENT_REBOOT_EXPIRED')
  return Object.freeze({ operationId: task.operationId, intentId: reboot.intentId, deviceId: reboot.deviceId, executionNonce: reboot.executionNonce, expiresAt: reboot.expiresAt, targetDigest: reboot.targetDigest })
}
