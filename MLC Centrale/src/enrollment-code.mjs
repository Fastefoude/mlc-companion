/**
 * Code d'enrôlement MLC — encodage côté Central.
 *
 * Un seul bloc à copier depuis l'administration du Central et à coller sur le
 * Pi : il contient le jeton d'invitation, l'URL HTTPS du Central **et** la CA
 * publique d'enrôlement. L'agent construit ainsi un `bootstrap.json` complet
 * sans aucun premier contact TLS non vérifié.
 *
 * Format normatif (partagé avec ServerCOM/tools/mlc-agent-manager/enrollment-code.js) :
 *
 *     mlc1.<base64url(JSON {"v":1,"u":<url>,"t":<token>,"c":<pem>})>
 *
 * Contraintes : `v` vaut 1 ; `u` est une origine HTTPS canonique ; `t` respecte
 * `^[A-Za-z0-9_-]{43}$` ; `c` est un certificat PEM. Aucune donnée secrète :
 * la CA est publique, le jeton est à usage unique et expire.
 */

const PREFIX = 'mlc1.'
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const MAX_CODE_LENGTH = 8 * 1024

function invalid() {
  const error = new Error('Code d’enrôlement invalide.')
  error.code = 'MLC_ENROLLMENT_CODE_INVALID'
  return error
}

function normalizeCentralUrl(value, allowInsecure = false) {
  if (typeof value !== 'string' || value.length === 0) throw invalid()
  let url
  try {
    url = new URL(value)
  } catch {
    throw invalid()
  }
  const protocols = allowInsecure ? ['https:', 'http:'] : ['https:']
  if (!protocols.includes(url.protocol) || url.hostname.length === 0 || url.username !== ''
    || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw invalid()
  }
  return url.origin
}

export function encodeEnrollmentCode({ centralBaseUrl, token, caCertificatePem, allowInsecureHttp = false } = {}) {
  if (typeof token !== 'string' || !TOKEN.test(token)) throw invalid()
  if (typeof caCertificatePem !== 'string' || !CERTIFICATE.test(caCertificatePem)) throw invalid()
  const origin = normalizeCentralUrl(centralBaseUrl, allowInsecureHttp)
  const insecure = origin.startsWith('http:')
  if (insecure && !allowInsecureHttp) throw invalid()
  const payload = JSON.stringify({
    v: 1,
    u: origin,
    t: token,
    c: caCertificatePem,
    ...(insecure ? { i: 1 } : {}),
  })
  const code = `${PREFIX}${Buffer.from(payload, 'utf8').toString('base64url')}`
  if (code.length > MAX_CODE_LENGTH) throw invalid()
  return code
}

export function parseEnrollmentCode(code) {
  if (typeof code !== 'string' || !code.startsWith(PREFIX) || code.length > MAX_CODE_LENGTH) throw invalid()
  const encoded = code.slice(PREFIX.length)
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw invalid()
  let payload
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  } catch {
    throw invalid()
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).sort().join(',') !== 'c,t,u,v' || payload.v !== 1
    || typeof payload.t !== 'string' || !TOKEN.test(payload.t)
    || typeof payload.c !== 'string' || !CERTIFICATE.test(payload.c)) throw invalid()
  // `i:1` marque explicitement un transport non chiffré : le Pi doit refuser
  // un code HTTP sans ce marqueur, et l'agent le journalise comme dégradé.
  const keys = Object.keys(payload).sort().join(',')
  const insecure = payload.i === 1
  if (keys !== (insecure ? 'c,i,t,u,v' : 'c,t,u,v')
    || payload.v !== 1
    || typeof payload.t !== 'string' || !TOKEN.test(payload.t)
    || typeof payload.c !== 'string' || !CERTIFICATE.test(payload.c)) throw invalid()
  const normalizedUrl = normalizeCentralUrl(payload.u, insecure)
  if (!insecure && normalizedUrl.startsWith('http:')) throw invalid()
  const canonical = Buffer.from(JSON.stringify({
    v: 1,
    u: normalizedUrl,
    t: payload.t,
    c: payload.c,
    ...(insecure ? { i: 1 } : {}),
  }), 'utf8').toString('base64url')
  if (canonical !== encoded) throw invalid()
  return Object.freeze({
    centralBaseUrl: normalizedUrl,
    token: payload.t,
    caCertificatePem: payload.c,
    allowInsecureTransport: insecure,
  })
}
