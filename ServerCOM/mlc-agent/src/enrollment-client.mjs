import { loadBootstrapInvitation as defaultLoadBootstrapInvitation } from './bootstrap.mjs'
import { createEnrollmentCsr as defaultCreateEnrollmentCsr } from './identity.mjs'
import { persistEnrolledIdentity as defaultPersistEnrolledIdentity } from './identity-store.mjs'
import { verifyIssuedIdentity as defaultVerifyIssuedIdentity } from './enrollment-verifier.mjs'
import { createEnrollmentTransport } from './enrollment-transport.mjs'
import { removeBootstrapInvitation as defaultRemoveBootstrapInvitation } from './bootstrap.mjs'
import { determineSourceAddress as defaultDetermineSourceAddress, isIpv4Literal } from './source-address.mjs'

function unavailable() {
  const error = new Error('Enrôlement mlc-agent indisponible.')
  error.code = 'MLC_AGENT_ENROLLMENT_UNAVAILABLE'
  return error
}

function rebootPort(baseUrl) {
  try {
    const url = new URL(baseUrl)
    const port = Number(url.port || '3000')
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
  } catch {
    return null
  }
}

/**
 * Recompose l'URL reboot remontée à Centrale : elle doit désigner l'IP source
 * que le noyau utilise pour joindre la Centrale (`eth1` sur le Pi), pas la
 * première interface trouvée (`eth0`). Le port ServerCOM vient de l'URL écrite
 * à l'installation ; seul l'hôte est réécrit.
 *
 * Repli explicite : si l'IP source n'est pas déterminable, la valeur fournie
 * par l'installation est conservée telle quelle (aucune valeur inventée). Sans
 * canal reboot, le bootstrap est renvoyé à l'identique.
 */
async function withSourceRebootUrl({ bootstrap, determineSourceAddress }) {
  const reboot = bootstrap?.reboot
  if (!reboot || typeof reboot !== 'object' || typeof reboot.baseUrl !== 'string') return bootstrap
  const port = rebootPort(reboot.baseUrl)
  if (port === null) return bootstrap
  let centralHost
  try {
    centralHost = new URL(bootstrap.central.baseUrl).hostname
  } catch {
    return bootstrap
  }
  let source
  try {
    source = await determineSourceAddress({ destination: centralHost })
  } catch {
    return bootstrap
  }
  if (!isIpv4Literal(source) || source === '0.0.0.0') return bootstrap
  const baseUrl = `http://${source}:${port}`
  if (baseUrl === reboot.baseUrl) return bootstrap
  return Object.freeze({ ...bootstrap, reboot: Object.freeze({ baseUrl, token: reboot.token }) })
}

export async function enrollAgent({
  loadBootstrapInvitation,
  createEnrollmentCsr,
  fetchFn,
  requestEnrollment,
  verifyIssuedIdentity,
  persistEnrolledIdentity,
  removeBootstrapInvitation,
  determineSourceAddress = defaultDetermineSourceAddress,
} = {}) {
  if (typeof loadBootstrapInvitation !== 'function' || typeof createEnrollmentCsr !== 'function'
    || (typeof fetchFn !== 'function' && typeof requestEnrollment !== 'function') || typeof verifyIssuedIdentity !== 'function'
    || typeof persistEnrolledIdentity !== 'function' || typeof removeBootstrapInvitation !== 'function') throw unavailable()

  try {
    const invitation = loadBootstrapInvitation()
    const bootstrap = await withSourceRebootUrl({ bootstrap: invitation, determineSourceAddress })
    const generated = await createEnrollmentCsr()
    const issued = typeof requestEnrollment === 'function'
      ? await requestEnrollment({ bootstrap, csrPem: generated.csrPem })
      : await (async () => {
        const payload = { token: bootstrap.token, csrPem: generated.csrPem }
        if (bootstrap.reboot !== undefined) payload.reboot = bootstrap.reboot
        const response = await fetchFn(new URL('/api/agent/v1/enroll', bootstrap.central.baseUrl).toString(), {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!response || response.status !== 201 || typeof response.json !== 'function') throw unavailable()
        return response.json()
      })()
    const identity = await verifyIssuedIdentity({ bootstrap, generated, issued })
    const persisted = await persistEnrolledIdentity({ identity })
    await removeBootstrapInvitation()
    return persisted
  } catch (error) {
    if (error?.code === 'MLC_AGENT_ENROLLMENT_UNAVAILABLE'
      && ['transport', 'tls', 'http_status', 'validation', 'persistence', 'indeterminate'].includes(error.enrollmentFailure?.category)) throw error
    throw unavailable()
  }
}

export function createEnrollmentClient({
  loadBootstrapInvitation = defaultLoadBootstrapInvitation,
  createEnrollmentCsr = defaultCreateEnrollmentCsr,
  transport = createEnrollmentTransport(),
  verifyIssuedIdentity = defaultVerifyIssuedIdentity,
  persistEnrolledIdentity = defaultPersistEnrolledIdentity,
  removeBootstrapInvitation = defaultRemoveBootstrapInvitation,
  determineSourceAddress = defaultDetermineSourceAddress,
} = {}) {
  if (!transport || typeof transport.enroll !== 'function') throw unavailable()
  return Object.freeze({
    enroll: () => enrollAgent({
      loadBootstrapInvitation,
      createEnrollmentCsr,
      requestEnrollment: (input) => transport.enroll(input),
      verifyIssuedIdentity,
      persistEnrolledIdentity,
      removeBootstrapInvitation,
      determineSourceAddress,
    }),
  })
}
