import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createBackupRetentionExecutor } from '../src/backup-retention-executor.mjs'

function state(createdAt) {
  return { createdAt, complete: true, verified: true }
}

async function createArchiveRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mlc-backup-retention-executor-'))
  const backups = Array.from({ length: 16 }, (_, index) => ({
    backupId: randomUUID(),
    createdAt: `2026-11-${String(28 - index).padStart(2, '0')}T12:00:00.000Z`,
  }))
  for (const { backupId } of backups) await mkdir(path.join(root, backupId))
  await mkdir(path.join(root, '.incoming-investigation'))
  await mkdir(path.join(root, 'not-a-backup'))
  await writeFile(path.join(root, 'ordinary-file'), 'keep')
  return { root, backups }
}

test('prépare un plan sec depuis les seuls répertoires UUID publiés sans supprimer ni toucher les entrants', async () => {
  const { root, backups } = await createArchiveRoot()
  const observed = []
  try {
    const executor = createBackupRetentionExecutor({
      verifier: {
        async inspect({ backupDirectory }) {
          const backupId = path.basename(backupDirectory)
          observed.push(backupId)
          return { backupId, ...state(backups.find((backup) => backup.backupId === backupId).createdAt) }
        },
      },
    })

    const result = await executor.execute({ backupRoot: root })

    assert.equal(result.apply, false)
    assert.equal(result.inspected.length, 16)
    assert.equal(result.deletable.length, 2)
    assert.deepEqual(result.deleted, [])
    assert.deepEqual(result.skipped, [])
    assert.equal(observed.length, 16)
    await access(path.join(root, '.incoming-investigation'))
    await access(path.join(root, result.deletable[0].backupId))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('supprime seulement les candidats toujours supprimables après une confirmation explicite', async () => {
  const { root, backups } = await createArchiveRoot()
  try {
    const executor = createBackupRetentionExecutor({
      verifier: {
        async inspect({ backupDirectory }) {
          const backupId = path.basename(backupDirectory)
          return { backupId, ...state(backups.find((backup) => backup.backupId === backupId).createdAt) }
        },
      },
    })

    await assert.rejects(
      () => executor.execute({ backupRoot: root, apply: true }),
      /confirmation explicite/i,
    )

    const preview = await executor.execute({ backupRoot: root })
    const result = await executor.execute({ backupRoot: root, apply: true, confirmation: 'DELETE_MLC_BACKUPS' })

    assert.equal(result.deleted.length, preview.deletable.length)
    assert.deepEqual(new Set(result.deleted), new Set(preview.deletable.map(({ backupId }) => backupId)))
    for (const backupId of result.deleted) {
      await assert.rejects(access(path.join(root, backupId)), { code: 'ENOENT' })
    }
    await access(path.join(root, '.incoming-investigation'))
    await access(path.join(root, 'not-a-backup'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('renonce à supprimer un candidat dont la vérification a changé depuis le plan initial', async () => {
  const { root, backups } = await createArchiveRoot()
  const calls = new Map()
  try {
    const executor = createBackupRetentionExecutor({
      verifier: {
        async inspect({ backupDirectory }) {
          const backupId = path.basename(backupDirectory)
          const count = (calls.get(backupId) ?? 0) + 1
          calls.set(backupId, count)
          const candidate = backups.find((backup) => backup.backupId === backupId)
          if (count > 1 && candidate.createdAt === '2026-11-13T12:00:00.000Z') {
            return { backupId, createdAt: candidate.createdAt, complete: true, verified: false }
          }
          return { backupId, ...state(candidate.createdAt) }
        },
      },
    })

    const target = backups.find(({ createdAt }) => createdAt === '2026-11-13T12:00:00.000Z')
    assert.ok(target)
    const result = await executor.execute({ backupRoot: root, apply: true, confirmation: 'DELETE_MLC_BACKUPS' })

    assert.equal(result.deleted.includes(target.backupId), false)
    assert.equal(result.skipped.includes(target.backupId), true)
    await access(path.join(root, target.backupId))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
