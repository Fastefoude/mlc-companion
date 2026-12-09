const STAGING_DATABASE_NAME = /^mlc_backup_restore_stage_[a-z0-9_]{8,63}$/

function assertStagingDatabaseName(databaseName) {
  if (typeof databaseName !== 'string' || !STAGING_DATABASE_NAME.test(databaseName)) {
    throw new Error('La base de restauration doit être une cible staging bornée.')
  }
}

function assertDump(dump) {
  if (!Buffer.isBuffer(dump) || dump.byteLength === 0) {
    throw new Error('Le dump PostgreSQL de restauration est invalide.')
  }
}

export function createPostgresBackupRestorer({ restoreDatabase } = {}) {
  if (typeof restoreDatabase !== 'function') throw new Error('restoreDatabase est requis.')

  return {
    async restore({ databaseName, dump } = {}) {
      assertStagingDatabaseName(databaseName)
      assertDump(dump)
      await restoreDatabase({ databaseName, dump })
    },
  }
}
