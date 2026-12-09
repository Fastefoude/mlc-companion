import { Client } from 'pg'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/

export const REFERENCED_ARTIFACTS_QUERY = `
  SELECT a.id, a.storage_key, a.sha256, a.byte_size
  FROM artifacts AS a
  WHERE EXISTS (SELECT 1 FROM operations AS o WHERE o.artifact_id = a.id)
     OR EXISTS (SELECT 1 FROM campaigns AS c WHERE c.artifact_id = a.id)
  ORDER BY a.id ASC
`

function mapArtifact(row) {
  if (typeof row?.id !== 'string' || !UUID.test(row.id)) throw new Error('id d’artefact PostgreSQL invalide.')
  if (typeof row.storage_key !== 'string' || !SHA256.test(row.storage_key)) throw new Error('storage_key PostgreSQL invalide.')
  if (typeof row.sha256 !== 'string' || !SHA256.test(row.sha256)) throw new Error('sha256 PostgreSQL invalide.')
  const byteSize = Number(row.byte_size)
  if (!Number.isSafeInteger(byteSize) || byteSize < 1) throw new Error('byte_size PostgreSQL invalide.')
  return Object.freeze({ artifactId: row.id, storageKey: row.storage_key, sha256: row.sha256, byteSize })
}

export function createBackupArtifactInventory({
  databaseUrl,
  createClient = (options) => new Client(options),
} = {}) {
  return Object.freeze({
    async listReferencedArtifacts() {
      const client = createClient({ connectionString: databaseUrl })
      try {
        await client.connect()
        const result = await client.query(REFERENCED_ARTIFACTS_QUERY)
        return Object.freeze(result.rows.map(mapArtifact))
      } finally {
        await client.end()
      }
    },
  })
}
