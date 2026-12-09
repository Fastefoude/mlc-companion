import dgram from 'node:dgram'

const LABEL = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IPV4_LITERAL = new RegExp(`^${LABEL}(?:\\.${LABEL}){3}$`)
const DEFAULT_TIMEOUT_MS = 5000

/**
 * Refus expurgé : aucune adresse n'est inventée et aucun détail du socket ne
 * sort. L'appelant peut alors retomber sur une valeur fournie explicitement.
 */
function unavailable() {
  const error = new Error('Adresse source mlc-agent indisponible.')
  error.code = 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE'
  return error
}

export function isIpv4Literal(value) {
  return typeof value === 'string' && IPV4_LITERAL.test(value)
}

function isUsablePort(value) {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

/**
 * Détermine l'IP locale que le noyau utiliserait pour joindre `destination`.
 *
 * Méthode : un socket UDP déconnecté est `connect()`-é vers l'hôte distant puis
 * `socket.address().address` lit l'adresse locale que le noyau a choisie. Un
 * `connect()` UDP n'émet aucune donnée : c'est la résolution de route côté
 * noyau, pas du trafic. Toute erreur (résolution, route absente, réponse
 * inexploitable) est un refus explicite — jamais une interface « au hasard ».
 *
 * `createSocket` est injectable pour les tests (double sans socket réel).
 */
export async function determineSourceAddress({
  destination,
  port = 9,
  createSocket = () => dgram.createSocket('udp4'),
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof destination !== 'string' || destination.length === 0 || destination.length > 253) throw unavailable()
  const targetPort = Number(port)
  if (!isUsablePort(targetPort)) throw unavailable()
  if (typeof createSocket !== 'function') throw unavailable()

  let socket
  try {
    socket = createSocket()
  } catch {
    throw unavailable()
  }
  if (!socket || typeof socket.connect !== 'function' || typeof socket.close !== 'function'
    || typeof socket.address !== 'function' || typeof socket.once !== 'function') throw unavailable()

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // La fermeture best-effort ne change pas le verdict.
      }
      callback(value)
    }

    const timer = setTimeout(() => finish(reject, unavailable()), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    socket.once('error', () => finish(reject, unavailable()))
    try {
      socket.connect(targetPort, destination, () => {
        let address
        try {
          const local = socket.address()
          address = local?.address
        } catch {
          finish(reject, unavailable())
          return
        }
        if (!isIpv4Literal(address) || address === '0.0.0.0') {
          finish(reject, unavailable())
          return
        }
        finish(resolve, address)
      })
    } catch {
      finish(reject, unavailable())
    }
  })
}
