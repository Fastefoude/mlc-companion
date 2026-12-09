import { loadMigrations, runMigrations } from '../src/migration-runner.mjs'

if (!process.env.MLC_DATABASE_URL) {
  throw new Error('MLC_DATABASE_URL est requis pour appliquer les migrations.')
}

const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))
const result = await runMigrations({
  databaseUrl: process.env.MLC_DATABASE_URL,
  migrations,
})

console.log(JSON.stringify(result))
