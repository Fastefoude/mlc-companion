import { baselineMigration } from '../src/migration-runner.mjs'

if (!process.env.MLC_DATABASE_URL) {
  throw new Error('MLC_DATABASE_URL est requis pour enregistrer le baseline initial.')
}

const result = await baselineMigration({
  databaseUrl: process.env.MLC_DATABASE_URL,
  name: '001_initial_schema.sql',
  requiredRelations: [
    'devices',
    'artifacts',
    'operations',
    'operation_events',
    'campaigns',
    'campaign_targets',
    'audit_log',
  ],
})

console.log(JSON.stringify(result))
