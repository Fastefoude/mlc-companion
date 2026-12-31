import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { isValidRebootHost } from './reboot-destination.mjs'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,128}$/
const HASH_PATTERN = /^[a-f0-9]{64}$/
const SERIAL_PATTERN = /^[a-f0-9]{16,128}$/
const REASON_PATTERN = /^[a-z][a-z0-9-]{0,63}$/
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._-]{1,160}$/
const SUBJECT_ALT_NAME_PATTERN = /^URI:urn:mlc:device:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function requireUuid(value, field) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`${field} est invalide.`)
  }
}

function requireBoundedString(value, field, maximum = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function requireDate(value, field) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} est invalide.`)
  }
  return value
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

function createBootstrapToken() {
  return randomBytes(32).toString('base64url')
}

function normalizeCertificate(input, deviceId) {
  requireUuid(input.id, 'certificate.id')
  if (typeof input.serialHex !== 'string' || !SERIAL_PATTERN.test(input.serialHex)) {
    throw new Error('certificate.serialHex est invalide.')
  }
  if (typeof input.publicKeySha256 !== 'string' || !HASH_PATTERN.test(input.publicKeySha256)) {
    throw new Error('certificate.publicKeySha256 est invalide.')
  }
  const expectedSan = `URI:urn:mlc:device:${deviceId}`
  if (input.subjectAltName !== expectedSan) {
    throw new Error('certificate.subjectAltName est invalide.')
  }
  const notBefore = requireDate(input.notBefore, 'certificate.notBefore')
  const notAfter = requireDate(input.notAfter, 'certificate.notAfter')
  if (Date.parse(notBefore) >= Date.parse(notAfter)) {
    throw new Error('certificate.notAfter doit être postérieur à certificate.notBefore.')
  }
  return {
    id: input.id,
    serialHex: input.serialHex,
    publicKeySha256: input.publicKeySha256,
    subjectAltName: input.subjectAltName,
    notBefore,
    notAfter,
  }
}

function mapCertificate(row) {
  return {
    id: row.id,
    deviceId: row.device_id,
    serialHex: row.serial_hex,
    publicKeySha256: row.public_key_sha256,
    subjectAltName: row.subject_alt_name,
    notBefore: row.not_before,
    notAfter: row.not_after,
  }
}

async function appendAudit(client, { id, actorType, actorId, action, objectType, objectId, result, metadataRedacted }) {
  await client.query(
    `INSERT INTO audit_log (
      id, actor_type, actor_id, action, object_type, object_id,
      correlation_id, result, metadata_redacted, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, now())`,
    [id, actorType, actorId, action, objectType, objectId, result, metadataRedacted],
  )
}

export function createEnrollmentRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
  createId = randomUUID,
  createToken = createBootstrapToken,
  now = () => new Date(),
}) {
  if (typeof databaseUrl !== 'string' || databaseUrl.length === 0) {
    throw new Error('databaseUrl est requis.')
  }

  async function withTransaction(work) {
    const client = createClient({ connectionString: databaseUrl })
    try {
      await client.connect()
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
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

  async function withClient(work) {
    const client = createClient({ connectionString: databaseUrl })
    try {
      await client.connect()
      return await work(client)
    } finally {
      await client.end()
    }
  }

  return Object.freeze({
    async listInvitations(deviceId) {
      requireUuid(deviceId, 'deviceId')
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT id, device_id, expires_at, consumed_at, revoked_at, created_at
           FROM device_enrollment_invitations
           WHERE device_id = $1
           ORDER BY created_at DESC, id DESC`,
          [deviceId],
        )
        return result.rows.map((row) => ({
          id: row.id, deviceId: row.device_id, expiresAt: row.expires_at,
          consumedAt: row.consumed_at, revokedAt: row.revoked_at, createdAt: row.created_at,
        }))
      })
    },

    async createInvitation(input) {
      requireUuid(input.id, 'id')
      requireUuid(input.deviceId, 'deviceId')
      requireBoundedString(input.createdBy, 'createdBy')
      const expiresAt = requireDate(input.expiresAt, 'expiresAt')
      const idempotencyKey = input.idempotencyKey
      if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey))) {
        throw new Error('idempotencyKey est invalide.')
      }
      if (Date.parse(expiresAt) <= now().getTime()) {
        throw new Error('expiresAt doit être dans le futur.')
      }
      const token = createToken()
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
        throw new Error('Le token bootstrap est invalide.')
      }

      return withTransaction(async (client) => {
        const device = await client.query(
          `SELECT id FROM devices
           WHERE id = $1 AND enrollment_state = 'pending' AND revoked_at IS NULL
           FOR UPDATE`,
          [input.deviceId],
        )
        if (device.rowCount !== 1) {
          throw new Error('Impossible de créer une invitation : appareil absent, non pending ou révoqué.')
        }
        if (idempotencyKey !== undefined) {
          const existing = await client.query(
            `SELECT id, device_id, expires_at
             FROM device_enrollment_invitations
             WHERE device_id = $1 AND created_by = $2 AND idempotency_key = $3
             FOR UPDATE`,
            [input.deviceId, input.createdBy, idempotencyKey],
          )
          if (existing.rowCount === 1) {
            const invitation = existing.rows[0]
            return Object.freeze({
              id: invitation.id, deviceId: invitation.device_id, expiresAt: invitation.expires_at,
              token: null, wasCreated: false,
            })
          }
        }
        await client.query(
          `UPDATE device_enrollment_invitations
           SET revoked_at = now()
           WHERE device_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
          [input.deviceId],
        )
        const inserted = await client.query(
          `INSERT INTO device_enrollment_invitations (
            id, device_id, token_hash, expires_at, created_by, idempotency_key, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, now())
          RETURNING id, device_id, expires_at`,
          [input.id, input.deviceId, hashToken(token), expiresAt, input.createdBy, idempotencyKey],
        )
        await appendAudit(client, {
          id: createId(), actorType: 'operator', actorId: input.createdBy,
          action: 'device.enrollment.invitation.created', objectType: 'device-enrollment-invitation',
          objectId: input.id, result: 'success', metadataRedacted: { deviceId: input.deviceId, expiresAt },
        })
        const invitation = inserted.rows[0]
        return Object.freeze({
          id: invitation.id,
          deviceId: invitation.device_id,
          expiresAt: invitation.expires_at,
          token,
        })
      })
    },

    async consumeInvitation(input) {
      if (typeof input?.issueCertificate === 'function') {
        if (typeof input.token !== 'string' || !TOKEN_PATTERN.test(input.token)) {
          throw new Error('token est invalide.')
        }
        requireBoundedString(input.actorId, 'actorId')
        return withTransaction(async (client) => {
          const invitation = await client.query(
            `SELECT i.id, i.device_id
             FROM device_enrollment_invitations i
             JOIN devices d ON d.id = i.device_id
             WHERE i.token_hash = $1
               AND i.expires_at > now()
               AND i.consumed_at IS NULL
               AND i.revoked_at IS NULL
               AND d.enrollment_state = 'pending'
               AND d.revoked_at IS NULL
             FOR UPDATE OF i, d`,
            [hashToken(input.token)],
          )
          if (invitation.rowCount !== 1) {
            throw new Error('Enrôlement refusé.')
          }
          const deviceId = invitation.rows[0].device_id
          const certificate = normalizeCertificate(await input.issueCertificate({ deviceId }), deviceId)
          const consumed = await client.query(
            `UPDATE device_enrollment_invitations
             SET consumed_at = now()
             WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
             RETURNING id`,
            [invitation.rows[0].id],
          )
          if (consumed.rowCount !== 1) {
            throw new Error('Enrôlement refusé.')
          }
          const inserted = await client.query(
            `INSERT INTO device_certificates (
              id, device_id, serial_hex, public_key_sha256, subject_alt_name,
              not_before, not_after, created_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
            RETURNING id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after`,
            [
              certificate.id, deviceId, certificate.serialHex, certificate.publicKeySha256,
              certificate.subjectAltName, certificate.notBefore, certificate.notAfter,
            ],
          )
          const enrolled = await client.query(
            `UPDATE devices
             SET enrollment_state = 'enrolled', updated_at = now()
             WHERE id = $1 AND enrollment_state = 'pending' AND revoked_at IS NULL
             RETURNING id`,
            [deviceId],
          )
          if (enrolled.rowCount !== 1) throw new Error('Enrôlement refusé.')
          await appendAudit(client, {
            id: createId(), actorType: 'system', actorId: input.actorId,
            action: 'device.enrollment.succeeded', objectType: 'device-certificate', objectId: certificate.id,
            result: 'success', metadataRedacted: {
              deviceId, invitationId: invitation.rows[0].id, serialHex: certificate.serialHex,
            },
          })
          return Object.freeze(mapCertificate(inserted.rows[0]))
        })
      }

      requireUuid(input.deviceId, 'deviceId')
      if (typeof input.token !== 'string' || !TOKEN_PATTERN.test(input.token)) {
        throw new Error('token est invalide.')
      }
      requireBoundedString(input.actorId, 'actorId')
      const certificate = normalizeCertificate(input.certificate, input.deviceId)

      return withTransaction(async (client) => {
        const device = await client.query(
          `SELECT id FROM devices
           WHERE id = $1 AND enrollment_state = 'pending' AND revoked_at IS NULL
           FOR UPDATE`,
          [input.deviceId],
        )
        if (device.rowCount !== 1) {
          throw new Error('Enrôlement refusé.')
        }
        const invitation = await client.query(
          `UPDATE device_enrollment_invitations
           SET consumed_at = now()
           WHERE device_id = $1
             AND token_hash = $2
             AND expires_at > now()
             AND consumed_at IS NULL
             AND revoked_at IS NULL
           RETURNING id`,
          [input.deviceId, hashToken(input.token)],
        )
        if (invitation.rowCount !== 1) {
          throw new Error('Enrôlement refusé.')
        }
        const inserted = await client.query(
          `INSERT INTO device_certificates (
            id, device_id, serial_hex, public_key_sha256, subject_alt_name,
            not_before, not_after, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
          RETURNING id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after`,
          [
            certificate.id, input.deviceId, certificate.serialHex, certificate.publicKeySha256,
            certificate.subjectAltName, certificate.notBefore, certificate.notAfter,
          ],
        )
        await client.query(
          `UPDATE devices
           SET enrollment_state = 'enrolled', updated_at = now()
           WHERE id = $1 AND enrollment_state = 'pending' AND revoked_at IS NULL
           RETURNING id`,
          [input.deviceId],
        )
        await appendAudit(client, {
          id: createId(), actorType: 'system', actorId: input.actorId,
          action: 'device.enrollment.succeeded', objectType: 'device-certificate', objectId: certificate.id,
          result: 'success', metadataRedacted: {
            deviceId: input.deviceId,
            invitationId: invitation.rows[0].id,
            serialHex: certificate.serialHex,
          },
        })
        return Object.freeze(mapCertificate(inserted.rows[0]))
      })
    },

    async renewCertificate(input) {
      requireUuid(input?.deviceId, 'deviceId')
      requireBoundedString(input.csrPem, 'csrPem', 32768)
      requireBoundedString(input.actorId, 'actorId')
      if (typeof input.issueCertificate !== 'function') {
        throw new Error('issueCertificate est requis.')
      }

      return withTransaction(async (client) => {
        const activeCertificate = await client.query(
          `SELECT d.id AS device_id, c.id AS certificate_id
           FROM devices d
           JOIN device_certificates c ON c.device_id = d.id
           WHERE d.id = $1
             AND d.enrollment_state = 'enrolled'
             AND d.revoked_at IS NULL
             AND c.revoked_at IS NULL
             AND c.not_before <= now()
             AND c.not_after > now()
           FOR UPDATE OF d, c`,
          [input.deviceId],
        )
        if (activeCertificate.rowCount !== 1) {
          throw new Error('Renouvellement refusé.')
        }

        const deviceId = activeCertificate.rows[0].device_id
        const certificate = normalizeCertificate(await input.issueCertificate({ deviceId, csrPem: input.csrPem }), deviceId)
        const replacement = await client.query(
          `WITH revoked AS (
             UPDATE device_certificates
             SET revoked_at = now(),
                 revocation_reason = 'renewed',
                 replaced_by_certificate_id = $2
             WHERE id = $1 AND device_id = $3 AND revoked_at IS NULL
             RETURNING id
           ), inserted AS (
             INSERT INTO device_certificates (
               id, device_id, serial_hex, public_key_sha256, subject_alt_name,
               not_before, not_after, created_at
             )
             SELECT $2, $3, $4, $5, $6, $7, $8, now()
             FROM revoked
             RETURNING id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after
           )
           SELECT id, device_id, serial_hex, public_key_sha256, subject_alt_name, not_before, not_after
           FROM inserted`,
          [
            activeCertificate.rows[0].certificate_id, certificate.id, deviceId, certificate.serialHex,
            certificate.publicKeySha256, certificate.subjectAltName, certificate.notBefore, certificate.notAfter,
          ],
        )
        if (replacement.rowCount !== 1) {
          throw new Error('Renouvellement refusé.')
        }
        await appendAudit(client, {
          id: createId(), actorType: 'system', actorId: input.actorId,
          action: 'device.certificate.renewed', objectType: 'device-certificate', objectId: certificate.id,
          result: 'success', metadataRedacted: {
            deviceId, previousCertificateId: activeCertificate.rows[0].certificate_id,
            serialHex: certificate.serialHex,
          },
        })
        return Object.freeze(mapCertificate(replacement.rows[0]))
      })
    },

    async authenticateMtls(input) {
      if (typeof input?.serialHex !== 'string' || !SERIAL_PATTERN.test(input.serialHex)) {
        throw new Error('serialHex est invalide.')
      }
      if (typeof input.publicKeySha256 !== 'string' || !HASH_PATTERN.test(input.publicKeySha256)) {
        throw new Error('publicKeySha256 est invalide.')
      }
      if (typeof input.subjectAltName !== 'string' || !SUBJECT_ALT_NAME_PATTERN.test(input.subjectAltName)) {
        throw new Error('subjectAltName est invalide.')
      }
      return withTransaction(async (client) => {
        const authenticated = await client.query(
          `SELECT d.id, d.device_public_id
           FROM device_certificates c
           JOIN devices d ON d.id = c.device_id
           WHERE c.serial_hex = $1
             AND c.public_key_sha256 = $2
             AND c.subject_alt_name = $3
             AND c.revoked_at IS NULL
             AND c.not_before <= now()
             AND c.not_after > now()
             AND d.enrollment_state = 'enrolled'
             AND d.revoked_at IS NULL`,
          [input.serialHex.toLowerCase(), input.publicKeySha256.toLowerCase(), input.subjectAltName],
        )
        if (authenticated.rowCount !== 1) return null
        return Object.freeze({
          id: authenticated.rows[0].id,
          devicePublicId: authenticated.rows[0].device_public_id,
        })
      })
    },

    async revokeDeviceEnrollment(input) {
      requireUuid(input.deviceId, 'deviceId')
      requireBoundedString(input.actorId, 'actorId')
      if (typeof input.reason !== 'string' || !REASON_PATTERN.test(input.reason)) {
        throw new Error('reason est invalide.')
      }

      return withTransaction(async (client) => {
        const device = await client.query(
          'SELECT id FROM devices WHERE id = $1 FOR UPDATE',
          [input.deviceId],
        )
        if (device.rowCount !== 1) return false
        await client.query(
          `UPDATE devices
           SET enrollment_state = 'revoked', revoked_at = COALESCE(revoked_at, now()), updated_at = now()
           WHERE id = $1`,
          [input.deviceId],
        )
        await client.query(
          `UPDATE device_enrollment_invitations
           SET revoked_at = COALESCE(revoked_at, now())
           WHERE device_id = $1 AND consumed_at IS NULL`,
          [input.deviceId],
        )
        await client.query(
          `UPDATE device_certificates
           SET revoked_at = COALESCE(revoked_at, now()), revocation_reason = COALESCE(revocation_reason, $2)
           WHERE device_id = $1 AND revoked_at IS NULL`,
          [input.deviceId, input.reason],
        )
        await appendAudit(client, {
          id: createId(), actorType: 'operator', actorId: input.actorId,
          action: 'device.enrollment.revoked', objectType: 'device', objectId: input.deviceId,
          result: 'success', metadataRedacted: { reason: input.reason },
        })
        return true
      })
    },
    // Canal de reboot distant : jeton créé par ServerCOM et remonté à
    // l'enrôlement, puis adresse LAN du point push. Un seul canal par appareil.
    async recordRebootChannel({ deviceId, token, baseUrl }) {
      requireUuid(deviceId, 'deviceId')
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
        throw new Error('token reboot est invalide.')
      }
      if (typeof baseUrl !== 'string' || !/^http:\/\/(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(baseUrl)) {
        throw new Error('baseUrl reboot est invalide.')
      }
      return withClient(async (client) => {
        await client.query(
          `INSERT INTO device_reboot_channels (device_id, bearer_token, servercom_base_url, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (device_id) DO UPDATE
             SET bearer_token = EXCLUDED.bearer_token,
                 servercom_base_url = EXCLUDED.servercom_base_url,
                 updated_at = now()`,
          [deviceId, token, baseUrl],
        )
        return true
      })
    },
    async updateRebootHost({ deviceId, host, identity }) {
      requireUuid(deviceId, 'deviceId')
      if (!isValidRebootHost(host)) throw new Error('Hôte reboot invalide.')
      if (typeof identity?.serialHex !== 'string' || !SERIAL_PATTERN.test(identity.serialHex)
        || typeof identity.publicKeySha256 !== 'string' || !HASH_PATTERN.test(identity.publicKeySha256)
        || typeof identity.subjectAltName !== 'string' || !SUBJECT_ALT_NAME_PATTERN.test(identity.subjectAltName)) {
        throw new Error('Identité mTLS invalide.')
      }
      return withClient(async (client) => {
        const result = await client.query(
          `WITH active AS MATERIALIZED (
             SELECT d.id FROM devices d
             JOIN device_certificates c ON c.device_id = d.id
             WHERE d.id = $1 AND d.enrollment_state = 'enrolled' AND d.revoked_at IS NULL
               AND c.serial_hex = $3 AND c.public_key_sha256 = $4 AND c.subject_alt_name = $5
               AND c.revoked_at IS NULL AND c.not_before <= now() AND c.not_after > now()
             FOR UPDATE OF d, c
           )
           UPDATE device_reboot_channels
           SET servercom_base_url = regexp_replace(servercom_base_url, '^(https?://)[^/:?#@]+', E'\\\\1' || $2)
           WHERE device_id IN (SELECT id FROM active)
             AND servercom_base_url ~ '^https?://[^/:?#@]+(:[0-9]+)?([/?#]|$)'`,
          [deviceId, host, identity.serialHex.toLowerCase(), identity.publicKeySha256.toLowerCase(), identity.subjectAltName],
        )
        return result.rowCount === 1
      })
    },
    async listConfigChannels() {
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT device_id, bearer_token, servercom_base_url
           FROM device_reboot_channels
           ORDER BY device_id ASC`,
        )
        return result.rows.map((row) => ({
          deviceId: row.device_id,
          channel: { token: row.bearer_token, baseUrl: row.servercom_base_url },
        }))
      })
    },
    async getRebootChannel({ deviceId }) {
      requireUuid(deviceId, 'deviceId')
      return withClient(async (client) => {
        const result = await client.query(
          `SELECT bearer_token, servercom_base_url FROM device_reboot_channels WHERE device_id = $1`,
          [deviceId],
        )
        if (result.rowCount !== 1) return null
        return { token: result.rows[0].bearer_token, baseUrl: result.rows[0].servercom_base_url }
      })
    },
  })
}
