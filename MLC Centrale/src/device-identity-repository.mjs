import { createHash, randomBytes } from 'node:crypto'
import { Client } from 'pg'

const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DEVICE_PUBLIC_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const AGENT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,128}$/

function validateDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    throw new Error('deviceId est invalide.')
  }
}

function validateDevicePublicId(devicePublicId) {
  if (typeof devicePublicId !== 'string' || !DEVICE_PUBLIC_ID_PATTERN.test(devicePublicId)) {
    throw new Error('devicePublicId est invalide.')
  }
}

function validateToken(token) {
  if (typeof token !== 'string' || !AGENT_TOKEN_PATTERN.test(token)) {
    throw new Error('Le secret agent est invalide.')
  }
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

function createAgentToken() {
  return randomBytes(32).toString('base64url')
}

export function createDeviceIdentityRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
  createToken = createAgentToken,
}) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0) {
    throw new Error('databaseUrl est requis.')
  }

  async function issue({ deviceId }) {
    validateDeviceId(deviceId)
    const token = createToken()
    validateToken(token)
    const client = createClient({ connectionString: databaseUrl })

    try {
      await client.connect()
      await client.query('BEGIN')
      const result = await client.query(`
        INSERT INTO device_credentials (device_id, token_hash, issued_at, revoked_at)
        SELECT id, $2, now(), NULL
        FROM devices
        WHERE id = $1
          AND enrollment_state = 'enrolled'
          AND revoked_at IS NULL
        ON CONFLICT (device_id) DO UPDATE
          SET token_hash = EXCLUDED.token_hash,
              issued_at = EXCLUDED.issued_at,
              revoked_at = NULL
        RETURNING device_id
      `, [deviceId, tokenHash(token)])
      if (result.rowCount !== 1) {
        throw new Error('Impossible d’émettre un secret : appareil absent, non enrôlé ou révoqué.')
      }
      await client.query('COMMIT')
      return Object.freeze({ token })
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        // La connexion ou la transaction peut avoir échoué avant son ouverture.
      }
      throw error
    } finally {
      await client.end()
    }
  }

  async function authenticate({ devicePublicId, token }) {
    validateDevicePublicId(devicePublicId)
    validateToken(token)
    const client = createClient({ connectionString: databaseUrl })

    try {
      await client.connect()
      const result = await client.query(`
        UPDATE devices AS device
        SET last_seen_at = now(), updated_at = now()
        FROM device_credentials AS credential
        WHERE device.id = credential.device_id
          AND device.device_public_id = $1
          AND credential.token_hash = $2
          AND credential.revoked_at IS NULL
          AND device.revoked_at IS NULL
          AND device.enrollment_state = 'enrolled'
        RETURNING device.id, device.device_public_id
      `, [devicePublicId, tokenHash(token)])
      if (result.rowCount !== 1) return null
      return Object.freeze({
        id: result.rows[0].id,
        devicePublicId: result.rows[0].device_public_id,
      })
    } finally {
      await client.end()
    }
  }

  async function revoke({ deviceId }) {
    validateDeviceId(deviceId)
    const client = createClient({ connectionString: databaseUrl })

    try {
      await client.connect()
      const result = await client.query(`
        UPDATE device_credentials
        SET revoked_at = COALESCE(revoked_at, now())
        WHERE device_id = $1
        RETURNING device_id
      `, [deviceId])
      return result.rowCount === 1
    } finally {
      await client.end()
    }
  }

  return Object.freeze({ issue, authenticate, revoke })
}
