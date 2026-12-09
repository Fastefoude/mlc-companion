import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const TOKEN_BYTES = 32
const CSRF_BYTES = 32
const LOGIN = /^[^\u0000-\u001f\u007f]{1,64}$/
const ROLES = new Set(['reader', 'operator', 'administrator'])

function validateSessionInput({ login, role }) {
  if (typeof login !== 'string' || !LOGIN.test(login)) {
    throw new Error('Identifiant de session invalide')
  }
  if (!ROLES.has(role)) {
    throw new Error('Rôle de session invalide')
  }
}

function hashToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function tokensEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return timingSafeEqual(Buffer.from(hashToken(left), 'hex'), Buffer.from(hashToken(right), 'hex'))
}

export function createOperatorSessionStore({
  ttlMilliseconds = 3_600_000,
  now = () => Date.now(),
  createToken = () => randomBytes(TOKEN_BYTES).toString('base64url'),
  createCsrfToken = () => randomBytes(CSRF_BYTES).toString('base64url'),
} = {}) {
  if (!Number.isInteger(ttlMilliseconds) || ttlMilliseconds < 1) {
    throw new Error('ttlMilliseconds doit être un entier positif')
  }

  const sessions = new Map()

  function removeExpired() {
    const currentTime = now()
    for (const [tokenHash, session] of sessions) {
      if (session.expiresAt <= currentTime) sessions.delete(tokenHash)
    }
  }

  function activeSession(token) {
    if (typeof token !== 'string' || token.length === 0) return null
    const tokenHash = hashToken(token)
    const session = sessions.get(tokenHash)
    if (!session) return null
    if (session.expiresAt <= now()) {
      sessions.delete(tokenHash)
      return null
    }
    return session
  }

  return Object.freeze({
    hashToken,

    create(input) {
      validateSessionInput(input)
      removeExpired()
      const token = createToken()
      const tokenHash = hashToken(token)
      // Le jeton CSRF naît avec la session : il n'est jamais journalisé et
      // n'est délivré qu'au porteur du cookie de session correspondant.
      const csrfToken = createCsrfToken()
      if (typeof csrfToken !== 'string' || csrfToken.length === 0) {
        throw new Error('Jeton CSRF invalide')
      }
      sessions.set(tokenHash, {
        login: input.login,
        role: input.role,
        expiresAt: now() + ttlMilliseconds,
        csrfToken,
      })
      return token
    },

    validate(token) {
      if (typeof token !== 'string' || token.length === 0) {
        return { valid: false, reason: 'unknown' }
      }

      const candidateHash = hashToken(token)
      const session = sessions.get(candidateHash)
      if (!session) return { valid: false, reason: 'unknown' }

      if (session.expiresAt <= now()) {
        sessions.delete(candidateHash)
        return { valid: false, reason: 'expired' }
      }

      return { valid: true, login: session.login, role: session.role }
    },

    // Renvoie le jeton CSRF de la session identifiée par le cookie. Jamais
    // exposé hors de la réponse authentifiée qui le demande.
    csrf(token) {
      const session = activeSession(token)
      return session ? session.csrfToken : null
    },

    // Vérifie que le jeton présenté appartient bien à CETTE session. Un jeton
    // d'une autre session valide est refusé.
    verifyCsrf(token, csrfToken) {
      const session = activeSession(token)
      if (!session) return false
      return tokensEqual(session.csrfToken, csrfToken)
    },

    // Rotation explicite : l'ancien jeton devient immédiatement invalide.
    rotateCsrf(token) {
      const session = activeSession(token)
      if (!session) return null
      const next = createCsrfToken()
      if (typeof next !== 'string' || next.length === 0) return null
      session.csrfToken = next
      return next
    },

    revoke(token) {
      if (typeof token !== 'string' || token.length === 0) return false
      const candidateHash = hashToken(token)
      if (!sessions.has(candidateHash)) return false
      sessions.delete(candidateHash)
      return true
    },
  })
}
