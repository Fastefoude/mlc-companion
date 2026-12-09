import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const HASH_PREFIX = 'scrypt'
const LOGIN = /^[^\u0000-\u001f\u007f]{1,64}$/
const MINIMUM_PASSWORD_LENGTH = 12

function validateLogin(login) {
  if (typeof login !== 'string' || !LOGIN.test(login)) {
    throw new Error('Identifiant opérateur invalide')
  }
  return login
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MINIMUM_PASSWORD_LENGTH) {
    throw new Error(`Le mot de passe opérateur doit contenir au moins ${MINIMUM_PASSWORD_LENGTH} caractères`)
  }
  return password
}

function parsePasswordHash(passwordHash) {
  if (typeof passwordHash !== 'string') return null
  const [prefix, saltValue, derivedValue, extra] = passwordHash.split('$')
  if (prefix !== HASH_PREFIX || !saltValue || !derivedValue || extra !== undefined) return null

  try {
    const salt = Buffer.from(saltValue, 'base64url')
    const derived = Buffer.from(derivedValue, 'base64url')
    if (salt.length !== 16 || derived.length !== 32) return null
    return { salt, derived }
  } catch {
    return null
  }
}

export async function hashOperatorPassword(password) {
  validatePassword(password)
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, 32)
  return `${HASH_PREFIX}$${salt.toString('base64url')}$${Buffer.from(derived).toString('base64url')}`
}

export async function verifyOperatorPassword(password, passwordHash) {
  if (typeof password !== 'string') return false
  const parsed = parsePasswordHash(passwordHash)
  if (!parsed) return false

  try {
    const actual = Buffer.from(await scrypt(password, parsed.salt, parsed.derived.length))
    return actual.length === parsed.derived.length && timingSafeEqual(actual, parsed.derived)
  } catch {
    return false
  }
}

function validateCredentials(value) {
  if (!value || typeof value !== 'object') throw new Error('Fichier d’identifiants opérateur invalide')
  const login = validateLogin(value.login)
  if (!parsePasswordHash(value.passwordHash)) throw new Error('Fichier d’identifiants opérateur invalide')
  return Object.freeze({ version: 1, login, passwordHash: value.passwordHash })
}

function sameText(left, right) {
  const candidate = Buffer.from(String(left), 'utf8')
  const expected = Buffer.from(String(right), 'utf8')
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

export function createOperatorCredentialStore({ filePath }) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('Le chemin du fichier d’identifiants opérateur est requis')
  }

  async function readCredentials() {
    try {
      return validateCredentials(JSON.parse(await readFile(filePath, 'utf8')))
    } catch {
      return null
    }
  }

  async function writeCredentials(credentials) {
    const value = validateCredentials(credentials)
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
    const temporaryPath = `${filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
    await writeFile(temporaryPath, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600 })
    try {
      await rename(temporaryPath, filePath)
      if (process.platform !== 'win32') await chmod(filePath, 0o600)
    } catch (error) {
      await import('node:fs/promises').then(({ rm }) => rm(temporaryPath, { force: true }))
      throw error
    }
  }

  return Object.freeze({
    async isConfigured() {
      return (await readCredentials()) !== null
    },
    getCredentials: readCredentials,
    async setCredentials({ login, password }) {
      await writeCredentials({ login: validateLogin(login), passwordHash: await hashOperatorPassword(password) })
    },
    async verifyLogin(login) {
      const credentials = await readCredentials()
      return Boolean(credentials && sameText(login, credentials.login))
    },
    async verifyPassword(password) {
      const credentials = await readCredentials()
      return Boolean(credentials && await verifyOperatorPassword(password, credentials.passwordHash))
    },
    async authenticate({ login, password }) {
      const credentials = await readCredentials()
      if (!credentials) return false
      const loginMatches = typeof login === 'string' && sameText(login, credentials.login)
      const passwordMatches = await verifyOperatorPassword(password, credentials.passwordHash)
      return loginMatches && passwordMatches
    },
  })
}
