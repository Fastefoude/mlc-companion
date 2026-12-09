import { Client } from 'pg'

function requireBoundedString(value, field, maximum) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} doit contenir entre 1 et ${maximum} caractères.`)
  }
}

function normalizeArtifact(input) {
  requireBoundedString(input.id, 'id', 36)
  requireBoundedString(input.kind, 'kind', 96)
  requireBoundedString(input.version, 'version', 160)
  if (typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256)) {
    throw new Error('sha256 doit être un hash SHA-256 hexadécimal minuscule.')
  }
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 1) {
    throw new Error('byteSize doit être un entier positif.')
  }
  requireBoundedString(input.sourceUriOrProvenance, 'sourceUriOrProvenance', 1_000)
  requireBoundedString(input.validationState, 'validationState', 64)
  requireBoundedString(input.storageKey, 'storageKey', 256)
  return input
}

function mapByteSize(byteSize) {
  const normalized = typeof byteSize === 'number' ? byteSize : Number(byteSize)
  if (!Number.isSafeInteger(normalized) || normalized < 1) {
    throw new Error('byte_size PostgreSQL invalide.')
  }
  return normalized
}

function mapArtifact(row) {
  if (!row) return null
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    sha256: row.sha256,
    byteSize: mapByteSize(row.byte_size),
    sourceUriOrProvenance: row.source_uri_or_provenance,
    validationState: row.validation_state,
    storageKey: row.storage_key,
  }
}

export function createArtifactRepository({
  databaseUrl,
  createClient = (options) => new Client(options),
} = {}) {
  return Object.freeze({
    async register(input) {
      const artifact = normalizeArtifact(input)
      const client = createClient({ connectionString: databaseUrl })
      try {
        await client.connect()
        const inserted = await client.query(
          `INSERT INTO artifacts (
             id, kind, version, sha256, byte_size, source_uri_or_provenance,
             validation_state, storage_key, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
           ON CONFLICT (sha256) DO NOTHING
           RETURNING id, kind, version, sha256, byte_size, source_uri_or_provenance,
                     validation_state, storage_key`,
          [
            artifact.id, artifact.kind, artifact.version, artifact.sha256, artifact.byteSize,
            artifact.sourceUriOrProvenance, artifact.validationState, artifact.storageKey,
          ],
        )
        if (inserted.rows[0]) return mapArtifact(inserted.rows[0])
        const existing = await client.query(
          `SELECT id, kind, version, sha256, byte_size, source_uri_or_provenance,
                  validation_state, storage_key
           FROM artifacts WHERE sha256 = $1`,
          [artifact.sha256],
        )
        if (!existing.rows[0]) throw new Error('Enregistrement idempotent d’artefact incohérent.')
        return mapArtifact(existing.rows[0])
      } finally {
        await client.end()
      }
    },
  })
}
