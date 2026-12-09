import assert from 'node:assert/strict'
import test from 'node:test'
import { planBackupRetention } from '../src/backup-retention.mjs'

function backup(day, { complete = true, verified = true } = {}) {
  return {
    backupId: `backup-${day}`,
    createdAt: `${day}T12:00:00.000Z`,
    complete,
    verified,
  }
}

test('conserve les fenêtres 14 quotidiennes, 8 hebdomadaires et 12 mensuelles en UTC', () => {
  const backups = [
    ...Array.from({ length: 16 }, (_, index) => backup(`2026-11-${String(28 - index).padStart(2, '0')}`)),
    backup('2026-10-24'),
    backup('2026-09-26'),
    backup('2026-08-29'),
    backup('2026-07-25'),
    backup('2026-06-27'),
    backup('2026-05-30'),
    backup('2026-04-25'),
    backup('2026-03-28'),
    backup('2026-02-28'),
    backup('2026-01-31'),
    backup('2025-12-27'),
  ]

  const plan = planBackupRetention({ backups })

  assert.equal(plan.retain.length, 25)
  assert.equal(plan.deletable.length, 2)
  assert.equal(plan.deletable.every(({ backupId }) => backupId < 'backup-2026-11-15'), true)
  assert.equal(plan.retain.some(({ backupId }) => backupId === 'backup-2026-11-28'), true)
  assert.equal(plan.retain.some(({ backupId }) => backupId === 'backup-2025-12-27'), true)
})

test('ne supprime jamais une sauvegarde incomplète ou non vérifiée et exige un point restaurable plus récent', () => {
  const backups = [
    backup('2026-11-28'),
    backup('2026-11-10'),
    backup('2026-10-01'),
    backup('2026-09-01'),
    backup('2026-08-01'),
    backup('2026-07-01'),
    backup('2026-06-01'),
    backup('2026-05-01'),
    backup('2026-04-01'),
    backup('2026-03-01'),
    backup('2026-02-01'),
    backup('2026-01-01'),
    backup('2025-12-01'),
    backup('2025-11-01'),
    backup('2025-10-01'),
    backup('2025-09-01'),
    backup('2025-08-01', { complete: false }),
    backup('2025-07-01', { verified: false }),
  ]

  const plan = planBackupRetention({ backups })
  const retained = new Set(plan.retain.map(({ backupId }) => backupId))
  const deletable = new Set(plan.deletable.map(({ backupId }) => backupId))

  assert.equal(retained.has('backup-2025-08-01'), true)
  assert.equal(retained.has('backup-2025-07-01'), true)
  assert.equal(deletable.has('backup-2025-08-01'), false)
  assert.equal(deletable.has('backup-2025-07-01'), false)
  assert.equal(deletable.has('backup-2025-09-01'), true)
})

test('retient un état dérivé sans createdAt lorsqu’il est incomplet ou non vérifié', () => {
  const plan = planBackupRetention({
    backups: [
      { backupId: 'legacy-v1', createdAt: null, complete: true, verified: false },
      backup('2026-11-28'),
    ],
  })

  assert.equal(plan.retain.some(({ backupId }) => backupId === 'legacy-v1'), true)
  assert.equal(plan.deletable.some(({ backupId }) => backupId === 'legacy-v1'), false)
})
