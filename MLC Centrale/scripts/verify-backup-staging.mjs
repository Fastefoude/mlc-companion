import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstat, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupArtifactRestorer } from '../src/backup-artifact-restorer.mjs'
import { createBackupCaRestorer } from '../src/backup-ca-restorer.mjs'
import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { createBackupStagingVerifier } from '../src/backup-staging-verifier.mjs'
import { loadBackupConfig } from '../src/config.mjs'
import { createPostgresBackupRestorer } from '../src/postgres-backup-restorer.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const USAGE = 'Usage: MLC_BACKUP_ROOT=<racine externe> MLC_BACKUP_KEY_FILE=<clé externe> MLC_ARTIFACT_STORAGE_ROOT=<racine active> node scripts/verify-backup-staging.mjs --backup-id <uuid>'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function parseArguments(args) {
  if (args.length === 2 && args[0] === '--backup-id' && UUID.test(args[1])) return { backupId: args[1] }
  throw new Error(USAGE)
}

function loadEnrollmentCa(environment) {
  const certificateFile = environment.MLC_ENROLLMENT_CA_CERTIFICATE_FILE
  const privateKeyFile = environment.MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE
  if (certificateFile === undefined && privateKeyFile === undefined) return null
  if (typeof certificateFile !== 'string' || certificateFile.length === 0
    || typeof privateKeyFile !== 'string' || privateKeyFile.length === 0) {
    throw new Error('Les fichiers de CA d’enrôlement doivent être fournis ensemble.')
  }
  return Object.freeze({ certificateFile, privateKeyFile })
}

function run(command, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) return resolve(Buffer.concat(stdout))
      reject(new Error(`Commande locale de staging échouée (${command}, code ${code}).`))
    })
    child.stdin.end(input)
  })
}

async function resolveContainerId() {
  const output = await run('docker', ['ps', '--filter', 'ancestor=postgres:18.7-bookworm', '--format', '{{.ID}}'])
  const containerId = output.toString('utf8').trim().split(/\s+/)[0]
  if (!/^[a-f0-9]{12,64}$/i.test(containerId ?? '')) throw new Error('Conteneur PostgreSQL local introuvable.')
  return containerId
}

function dockerPostgres(containerId, args, options) {
  const [tool, ...toolArgs] = args
  return run('docker', ['exec', '-i', '--user', 'postgres', containerId, tool, '--username', 'mlc_central_login', ...toolArgs], options)
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

async function scalar(containerId, databaseName, query) {
  const output = await dockerPostgres(containerId, ['psql', '--no-align', '--tuples-only', '--dbname', databaseName, '--command', query])
  return output.toString('utf8').trim()
}

async function verifyRestoredStaging({ containerId, stagingDatabaseName, stagingArtifactRoot, manifest }) {
  const migrations = (await dockerPostgres(containerId, ['psql', '--no-align', '--tuples-only', '--dbname', stagingDatabaseName, '--command', 'SELECT name FROM schema_migrations ORDER BY name']))
    .toString('utf8').trim().split(/\r?\n/).filter(Boolean)
  if (JSON.stringify(migrations) !== JSON.stringify([...manifest.migrationNames].sort())) {
    throw new Error('Les migrations staging ne correspondent pas au manifeste.')
  }
  for (const artifact of manifest.artifacts) {
    const artifactCount = await scalar(containerId, stagingDatabaseName, `SELECT count(*) FROM artifacts WHERE id = ${quoteLiteral(artifact.artifactId)} AND storage_key = ${quoteLiteral(artifact.storageKey)} AND sha256 = ${quoteLiteral(artifact.sha256)} AND byte_size = ${artifact.byteSize}`)
    const referenceCount = await scalar(containerId, stagingDatabaseName, `SELECT (SELECT count(*) FROM operations WHERE artifact_id = ${quoteLiteral(artifact.artifactId)}) + (SELECT count(*) FROM campaigns WHERE artifact_id = ${quoteLiteral(artifact.artifactId)})`)
    if (artifactCount !== '1' || Number(referenceCount) < 1) throw new Error('Les références PostgreSQL staging ne correspondent pas aux artefacts.')
    const content = await readFile(path.join(stagingArtifactRoot, artifact.storageKey))
    if (content.byteLength !== artifact.byteSize || sha256(content) !== artifact.sha256) throw new Error('Les artefacts staging ne correspondent pas au manifeste.')
  }
}

async function main() {
  let targetDatabase = null
  let stagingArtifactRoot = null
  let stagingCaRoot = null
  let containerId = null
  let stage = 'initialisation'
  try {
    const { backupId } = parseArguments(process.argv.slice(2))
    const artifactStorageRoot = process.env.MLC_ARTIFACT_STORAGE_ROOT
    if (typeof artifactStorageRoot !== 'string' || artifactStorageRoot.length === 0) throw new Error('Configuration de stockage active absente.')
    const backup = loadBackupConfig(process.env, artifactStorageRoot)
    const enrollmentCa = loadEnrollmentCa(process.env)
    if (!backup) throw new Error('Configuration de sauvegarde absente.')
    const backupRootMetadata = await lstat(backup.root)
    if (!backupRootMetadata.isDirectory() || backupRootMetadata.isSymbolicLink()) throw new Error('Racine de sauvegarde invalide.')
    const backupDirectory = path.join(path.resolve(backup.root), backupId)
    if (path.dirname(backupDirectory) !== path.resolve(backup.root)) throw new Error('Archive de sauvegarde invalide.')

    containerId = await resolveContainerId()
    targetDatabase = `mlc_backup_restore_stage_${randomUUID().replaceAll('-', '')}`
    stagingArtifactRoot = path.join(process.env.TMPDIR ?? os.tmpdir(), `mlc-backup-verify-stage-${randomUUID()}`)
    stagingCaRoot = path.join(process.env.TMPDIR ?? os.tmpdir(), `mlc-backup-verify-ca-stage-${randomUUID()}`)
    stage = 'création du staging PostgreSQL'
    await dockerPostgres(containerId, ['createdb', targetDatabase])

    const crypto = createBackupCrypto({ keyFile: backup.keyFile })
    const postgresRestorer = createPostgresBackupRestorer({
      restoreDatabase: ({ databaseName, dump }) => {
        stage = 'restauration PostgreSQL staging'
        return dockerPostgres(containerId, ['pg_restore', '--no-owner', '--no-privileges', '--dbname', databaseName], { input: dump })
      },
    })
    const artifactRestorer = createBackupArtifactRestorer({ crypto })
    const caRestorer = createBackupCaRestorer({ crypto })
    const verifier = createBackupStagingVerifier({
      crypto,
      postgresRestorer,
      artifactRestorer: {
        restoreToStaging(request) {
          stage = 'restauration des artefacts staging'
          return artifactRestorer.restoreToStaging(request)
        },
      },
      caRestorer: {
        restoreToStaging(request) {
          stage = 'restauration de la CA staging'
          return caRestorer.restoreToStaging(request)
        },
      },
      verifyRestoredStaging: (request) => {
        stage = 'contrôles de cohérence staging'
        return verifyRestoredStaging({ ...request, containerId })
      },
    })
    stage = 'restauration staging'
    const result = await verifier.verify({
      backupDirectory,
      backupId,
      stagingDatabaseName: targetDatabase,
      stagingArtifactRoot,
      stagingCaRoot,
      enrollmentCa,
    })
    console.log(JSON.stringify(result))
  } catch {
    console.error(`Vérification staging refusée à l’étape : ${stage}.`)
    process.exitCode = 2
  } finally {
    if (containerId && targetDatabase) {
      try {
        await dockerPostgres(containerId, ['dropdb', '--if-exists', targetDatabase])
      } catch {
        process.exitCode = 2
      }
    }
    if (stagingCaRoot) {
      try {
        await rm(stagingCaRoot, { recursive: true, force: true })
      } catch {
        process.exitCode = 2
      }
    }
    if (stagingArtifactRoot) {
      try {
        await rm(stagingArtifactRoot, { recursive: true, force: true })
      } catch {
        process.exitCode = 2
      }
    }
  }
}

await main()
