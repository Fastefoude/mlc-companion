import { createHash } from 'node:crypto'

const DATABASE_NAME = /^[a-z_][a-z0-9_]{0,62}$/

export function createPostgresBackup({ dumpDatabase } = {}) {
  if (typeof dumpDatabase !== 'function') throw new Error('dumpDatabase doit être une fonction.')

  return Object.freeze({
    async create({ databaseName } = {}) {
      if (typeof databaseName !== 'string' || !DATABASE_NAME.test(databaseName)) {
        throw new Error('Le nom de base PostgreSQL est invalide.')
      }
      const dump = await dumpDatabase({ databaseName })
      if (!Buffer.isBuffer(dump) || dump.length === 0) {
        throw new Error('Le dump PostgreSQL doit être un Buffer non vide.')
      }
      return Object.freeze({
        dump,
        sha256: createHash('sha256').update(dump).digest('hex'),
        byteSize: dump.byteLength,
      })
    },
  })
}
