import test from 'node:test'
import assert from 'node:assert/strict'
import { nextRestartAt, parseRestartTime } from '../src/restart-schedule.mjs'

const sunday = new Date('2026-11-29T10:00:00.000Z')   // dimanche
const monday = new Date('2026-11-30T10:00:00.000Z')   // lundi

test('off ne planifie rien', () => {
  assert.equal(nextRestartAt({ schedule: 'off', now: monday }), null)
})

test('weekly vise le dimanche suivant à l’heure demandée', () => {
  const next = nextRestartAt({ schedule: 'weekly', time: '03:00', now: monday })
  assert.equal(next.getDay(), 0, 'doit tomber un dimanche')
  assert.equal(next.getHours(), 3)
  assert.equal(next.getMinutes(), 0)
  assert.ok(next.getTime() > monday.getTime())
})

test('weekly depuis un dimanche après l’heure vise la semaine suivante', () => {
  const next = nextRestartAt({ schedule: 'weekly', time: '03:00', now: sunday })
  assert.equal(next.getDay(), 0)
  assert.ok(next.getTime() - sunday.getTime() >= 6 * 24 * 3600 * 1000)
})

test('monthly vise le 1er du mois suivant', () => {
  const next = nextRestartAt({ schedule: 'monthly', time: '03:00', now: monday })
  assert.equal(next.getDate(), 1)
  assert.equal(next.getMonth(), 11, 'décembre (0-indexé) depuis novembre')
  assert.equal(next.getHours(), 3)
})

test('une heure invalide est refusée', () => {
  assert.throws(() => parseRestartTime('3:00'), /HH:MM/)
  assert.throws(() => parseRestartTime('24:00'), /HH:MM/)
  assert.throws(() => parseRestartTime('03:60'), /HH:MM/)
})

test('une planification inconnue est refusée', () => {
  assert.throws(() => nextRestartAt({ schedule: 'daily', now: monday }), /planification inconnue/)
})
