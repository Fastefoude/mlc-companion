import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createBackupArtifactRestorer } from '../src/backup-artifact-restorer.mjs'
import { createBackupCrypto } from '../src/backup-crypto.mjs'

async function withTemporaryDirectory(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-artifact-restore-'))
  try {
    return await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function reference(content) {
  const sha256 = createHash('sha256').update(content).digest('hex')
  return { artifactId: '59b6a3d0-983f-45b7-9d25-7c2602e7b371', storageKey: sha256, sha256, byteSize: content.byteLength }
}

test('restaure uniquement les artefacts chiffrés et vérifiés vers une racine staging absente', async () => {
  await withTemporaryDirectory(async (temporaryRoot) => {
    const keyFile = path.join(temporaryRoot, 'backup.key')
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const stagingRoot = path.join(temporaryRoot, 'staging')
    const content = Buffer.from('artefact à restaurer', 'utf8')
    const artifact = reference(content)
    await writeFile(keyFile, randomBytes(32))
    await (await import('node:fs/promises')).mkdir(path.join(backupDirectory, 'artifacts'), { recursive: true })
    const crypto = createBackupCrypto({ keyFile })
    await writeFile(path.join(backupDirectory, 'artifacts', `${artifact.storageKey}.aesgcm`), crypto.encrypt(content))

    const restorer = createBackupArtifactRestorer({ crypto })
    const restored = await restorer.restoreToStaging({ backupDirectory, stagingRoot, artifacts: [artifact] })

    assert.deepEqual(restored, [artifact])
    assert.deepEqual(await readFile(path.join(stagingRoot, artifact.storageKey)), content)
  })
})

test('refuse un staging actif ou une enveloppe altérée et nettoie le staging créé', async () => {
  await withTemporaryDirectory(async (temporaryRoot) => {
    const keyFile = path.join(temporaryRoot, 'backup.key')
    const backupDirectory = path.join(temporaryRoot, 'backup')
    const stagingRoot = path.join(temporaryRoot, 'staging')
    const content = Buffer.from('artefact à restaurer', 'utf8')
    const artifact = reference(content)
    await writeFile(keyFile, randomBytes(32))
    await (await import('node:fs/promises')).mkdir(path.join(backupDirectory, 'artifacts'), { recursive: true })
    await writeFile(path.join(backupDirectory, 'artifacts', `${artifact.storageKey}.aesgcm`), Buffer.from('altéré'))

    const restorer = createBackupArtifactRestorer({ crypto: createBackupCrypto({ keyFile }) })
    await assert.rejects(() => restorer.restoreToStaging({ backupDirectory, stagingRoot: backupDirectory, artifacts: [artifact] }), /distinct/i)
    await assert.rejects(() => restorer.restoreToStaging({ backupDirectory, stagingRoot, artifacts: [artifact] }), /authentification|format/i)
    await assert.rejects(stat(stagingRoot), { code: 'ENOENT' })
  })
})
