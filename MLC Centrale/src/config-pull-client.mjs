const CHANNEL_TOKEN_PATTERN = /^[a-f0-9]{64}$/
const REVISION_PATTERN = /^[a-f0-9]{64}$/

function safeProjection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || !REVISION_PATTERN.test(value.revision)
    || !value.configuration || typeof value.configuration !== 'object' || Array.isArray(value.configuration)) return null
  const { enabled, central, device } = value.configuration
  if (typeof enabled !== 'boolean' || !central || typeof central !== 'object' || Array.isArray(central)
    || typeof central.baseUrl !== 'string' || central.baseUrl.length === 0 || central.baseUrl.length > 2048
    || !device || typeof device !== 'object' || Array.isArray(device)
    || !(typeof device.publicId === 'string' || device.publicId === null)) return null
  return {
    schemaVersion: 1,
    revision: value.revision,
    configuration: { enabled, central: { baseUrl: central.baseUrl }, device: { publicId: device.publicId } },
  }
}

function configProjectionUrl(channel) {
  if (!channel || typeof channel !== 'object' || typeof channel.baseUrl !== 'string'
    || !CHANNEL_TOKEN_PATTERN.test(channel.token)) return null
  try {
    const base = new URL(channel.baseUrl)
    if (base.protocol !== 'http:' || base.username !== '' || base.password !== ''
      || base.pathname !== '/' || base.search !== '' || base.hash !== '') return null
    return new URL('/api/config-projection', base).toString()
  } catch {
    return null
  }
}

export function createConfigPullClient({ fetch = globalThis.fetch, timeoutMilliseconds = 5_000 } = {}) {
  if (typeof fetch !== 'function' || !Number.isInteger(timeoutMilliseconds) || timeoutMilliseconds < 100 || timeoutMilliseconds > 30_000) {
    throw new Error('config_pull_client_invalid')
  }
  return Object.freeze({
    async pull(channel) {
      const url = configProjectionUrl(channel)
      if (!url) return { ok: false, reason: 'canal_invalide' }
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: { authorization: `Bearer ${channel.token}`, accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMilliseconds),
        })
        if (!response?.ok) return { ok: false, reason: response?.status === 401 ? 'refuse_par_servercom' : 'servercom_indisponible' }
        const body = await response.json()
        const projection = body?.ok === true ? safeProjection(body.projection) : null
        return projection ? { ok: true, projection } : { ok: false, reason: 'projection_invalide' }
      } catch {
        return { ok: false, reason: 'servercom_indisponible' }
      }
    },
  })
}
