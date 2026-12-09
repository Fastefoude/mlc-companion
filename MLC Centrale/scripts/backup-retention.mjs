import { createBackupCrypto } from '../src/backup-crypto.mjs'
import { loadBackupConfig } from '../src/config.mjs'
import { createBackupDirectoryVerifier } from '../src/backup-directory-verifier.mjs'
import { createBackupRetentionExecutor } from '../src/backup-retention-executor.mjs'

const USAGE = 'Usage: MLC_BACKUP_ROOT=<racine externe> MLC_BACKUP_KEY_FILE=<clé externe> MLC_ARTIFACT_STORAGE_ROOT=<racine active> node scripts/backup-retention.mjs [--apply --confirm-delete]'

function parseArguments(args) {
  if (args.length === 0) return { apply: false }
  if (args.length === 2 && args[0] === '--apply' && args[1] === '--confirm-delete') return { apply: true }
  if (args.includes('--apply')) throw new Error('Le mode --apply exige --confirm-delete.')
  throw new Error(USAGE)
}

function redact(entries) {
  return entries.map(({ backupId, createdAt }) => ({ backupId, createdAt }))
}

async function main() {
  try {
    const { apply } = parseArguments(process.argv.slice(2))
    const artifactStorageRoot = process.env.MLC_ARTIFACT_STORAGE_ROOT
    if (typeof artifactStorageRoot !== 'string' || artifactStorageRoot.length === 0) {
      throw new Error('MLC_ARTIFACT_STORAGE_ROOT est requis pour contrôler l’isolation de la racine de sauvegarde.')
    }
    const backup = loadBackupConfig(process.env, artifactStorageRoot)
    if (!backup) throw new Error('MLC_BACKUP_KEY_FILE et MLC_BACKUP_ROOT sont requis.')

    const crypto = createBackupCrypto({ keyFile: backup.keyFile })
    const verifier = createBackupDirectoryVerifier({ crypto })
    const executor = createBackupRetentionExecutor({ verifier })
    const result = await executor.execute({
      backupRoot: backup.root,
      apply,
      confirmation: apply ? 'DELETE_MLC_BACKUPS' : undefined,
    })
    console.log(JSON.stringify({
      mode: apply ? 'apply' : 'dry-run',
      inspected: result.inspected.length,
      retain: redact(result.retain),
      deletable: redact(result.deletable),
      deleted: result.deleted,
      skipped: result.skipped,
    }))
  } catch (error) {
    console.error(`Rétention refusée : ${error.message}`)
    if (error.message === USAGE) console.error(USAGE)
    process.exitCode = 2
  }
}

await main()
