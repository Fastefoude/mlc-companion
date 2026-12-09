import { readdir, readFile } from 'node:fs/promises'
import { Client } from 'pg'

const CREATE_MIGRATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`

function validateMigrationName(name) {
  if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/.test(name)) {
    throw new Error(`Nom de migration invalide : ${name}`)
  }
}

function validateMigrations(migrations) {
  let previousName = ''

  for (const migration of migrations) {
    validateMigrationName(migration.name)
    if (migration.name <= previousName) {
      throw new Error('Les migrations doivent être fournies dans un ordre strictement croissant.')
    }
    if (!migration.sql.trim()) {
      throw new Error(`Migration vide : ${migration.name}`)
    }
    previousName = migration.name
  }
}

export async function loadMigrations(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort()

  return Promise.all(names.map(async (name) => ({
    name,
    sql: await readFile(new URL(name, directory), 'utf8'),
  })))
}

export async function baselineMigration({
  databaseUrl,
  name,
  requiredRelations,
  createClient = (options) => new Client(options),
}) {
  validateMigrationName(name)
  if (!Array.isArray(requiredRelations) || requiredRelations.length === 0) {
    throw new Error('Le baseline exige au moins une relation attendue.')
  }

  const client = createClient({ connectionString: databaseUrl })

  try {
    await client.connect()
    await client.query(CREATE_MIGRATIONS_TABLE)
    await client.query('BEGIN')
    await client.query('LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE')

    const recorded = await client.query(
      'SELECT name FROM schema_migrations WHERE name = $1',
      [name],
    )
    if (recorded.rowCount > 0) {
      await client.query('COMMIT')
      return { baselined: name, skipped: true }
    }

    for (const relation of requiredRelations) {
      if (!/^[a-z_][a-z0-9_]*$/.test(relation)) {
        throw new Error(`Relation attendue invalide : ${relation}`)
      }
      const result = await client.query(
        'SELECT to_regclass($1) IS NOT NULL AS exists',
        [`public.${relation}`],
      )
      if (!result.rows[0]?.exists) {
        throw new Error(`Baseline refusé : relation attendue absente (${relation}).`)
      }
    }

    await client.query(
      'INSERT INTO schema_migrations (name) VALUES ($1)',
      [name],
    )
    await client.query('COMMIT')
    return { baselined: name, skipped: false }
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // La connexion peut avoir échoué avant l'ouverture de la transaction.
    }
    throw error
  } finally {
    await client.end()
  }
}

export async function runMigrations({
  databaseUrl,
  migrations,
  createClient = (options) => new Client(options),
}) {
  validateMigrations(migrations)

  const client = createClient({ connectionString: databaseUrl })
  const applied = []
  const skipped = []

  try {
    await client.connect()
    await client.query(CREATE_MIGRATIONS_TABLE)
    await client.query('BEGIN')
    await client.query('LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE')

    for (const migration of migrations) {
      const recorded = await client.query(
        'SELECT name FROM schema_migrations WHERE name = $1',
        [migration.name],
      )

      if (recorded.rowCount > 0) {
        skipped.push(migration.name)
        continue
      }

      await client.query(migration.sql)
      await client.query(
        'INSERT INTO schema_migrations (name) VALUES ($1)',
        [migration.name],
      )
      applied.push(migration.name)
    }

    await client.query('COMMIT')
    return { applied, skipped }
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // La connexion peut avoir échoué avant l'ouverture de la transaction.
    }
    throw error
  } finally {
    await client.end()
  }
}
