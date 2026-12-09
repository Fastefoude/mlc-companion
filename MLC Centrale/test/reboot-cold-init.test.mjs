import test from 'node:test'
import assert from 'node:assert/strict'
import { loadMigrations, runMigrations } from '../src/migration-runner.mjs'

// Composition à froid : le chemin d'initialisation standard de Centrale
// (npm run db:migrate -> loadMigrations -> runMigrations) part d'une base
// vide. Les seules frontières doublées sont le client PostgreSQL et sa
// persistance des migrations. Aucun serveur, socket ou réseau n'est ouvert.
const migrations = await loadMigrations(new URL('../migrations/', import.meta.url))

function createColdClient({ recorded = [] } = {}) {
  const applied = new Set(recorded)
  const calls = []
  let closed = false
  return {
    calls,
    get closed() { return closed },
    client: {
      async connect() {},
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        if (sql.startsWith('SELECT name FROM schema_migrations')) {
          return { rowCount: applied.has(parameters[0]) ? 1 : 0, rows: [] }
        }
        if (sql.startsWith('INSERT INTO schema_migrations')) {
          applied.add(parameters[0])
          return { rowCount: 1, rows: [] }
        }
        return { rowCount: 0, rows: [] }
      },
      async end() { closed = true },
    },
  }
}

test('la composition à froid crée le schéma reboot_intents au démarrage standard', async () => {
  const fake = createColdClient()
  const result = await runMigrations({
    databaseUrl: 'postgresql://local.test/mlc',
    migrations,
    createClient: () => fake.client,
  })

  assert.ok(result.applied.includes('010_reboot_intents.sql'))
  assert.equal(fake.closed, true)

  const executed = fake.calls.map(({ sql }) => sql)
  assert.ok(executed.some((sql) => /CREATE TABLE reboot_intents/i.test(sql)),
    'la table reboot_intents doit être créée à froid')
  assert.ok(executed.some((sql) => /CREATE TABLE reboot_dispatch_gate/i.test(sql)),
    'le garde de dispatch doit être créé à froid')
  assert.ok(executed.some((sql) => /reboot_intents_requested_by_idempotency_key_uniq/i.test(sql)),
    'la contrainte unique d idempotence doit être créée à froid')
  assert.ok(executed.some((sql) => /reboot_intent_targets_one_active_per_device/i.test(sql)),
    'la contrainte d unicité active par appareil doit être créée à froid')
  assert.ok(fake.calls.some(({ sql, parameters }) => /INSERT INTO schema_migrations/i.test(sql)
    && parameters[0] === '010_reboot_intents.sql'))
})

test('aucune migration reboot n est rejouée sur une base qui la déclare déjà', async () => {
  const fake = createColdClient({ recorded: migrations.map(({ name }) => name) })
  const result = await runMigrations({
    databaseUrl: 'postgresql://local.test/mlc',
    migrations,
    createClient: () => fake.client,
  })

  assert.deepEqual(result.applied, [])
  assert.ok(result.skipped.includes('010_reboot_intents.sql'))
  assert.equal(fake.calls.some(({ sql }) => /CREATE TABLE reboot_intents/i.test(sql)), false,
    'une base existante ne doit pas recevoir de migration rétroactive reboot_intents')
})

test('la migration reboot ne modifie aucun schéma préexistant par ALTER', async () => {
  const reboot = migrations.find(({ name }) => name === '010_reboot_intents.sql')
  assert.ok(reboot)
  assert.doesNotMatch(reboot.sql, /ALTER TABLE reboot_intents/i)
  assert.doesNotMatch(reboot.sql, /DROP TABLE/i)
})

test('la migration 012 retire les tables de la voie intents après leur création historique', async () => {
  const fake = createColdClient()
  const result = await runMigrations({
    databaseUrl: 'postgresql://local.test/mlc',
    migrations,
    createClient: () => fake.client,
  })

  assert.ok(result.applied.includes('012_reboot_intents_drop.sql'))
  const dropCall = fake.calls.find(({ sql }) => /DROP TABLE IF EXISTS reboot_intent_targets/i.test(sql))
  assert.ok(dropCall, 'la migration 012 doit être exécutée après 010')
  const statements = dropCall.sql.replace(/--.*$/gm, '').split(';').map((sql) => sql.replace(/\s+/g, ' ').trim()).filter(Boolean)
  assert.deepEqual(statements, [
    'DROP TABLE IF EXISTS reboot_intent_targets',
    'DROP TABLE IF EXISTS reboot_dispatch_gate',
    'DROP TABLE IF EXISTS reboot_intents',
  ])
})

