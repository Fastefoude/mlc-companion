import { Client } from 'pg'

export function createPostgresDatabase({ databaseUrl, createClient = (options) => new Client(options) }) {
  return Object.freeze({
    async ping() {
      const client = createClient({ connectionString: databaseUrl })

      try {
        await client.connect()
        const result = await client.query('SELECT 1 AS ready')
        return result.rows[0]?.ready === 1
      } finally {
        await client.end()
      }
    },
  })
}
