import test from 'node:test'
import assert from 'node:assert/strict'
import { createRebootPrerequisites } from '../src/reboot-prerequisites.mjs'

const BOOT_ID = '3f1d2c4b-5a69-4e8f-9b7c-1d2e3f4a5b6c'

function ready({ now = () => new Date('2026-12-08T12:00:00.000Z'), readBootId = () => BOOT_ID, probeStateDirectory = () => true, readTelemetryBootId = () => null } = {}) {
  return createRebootPrerequisites({ now, readBootId, probeStateDirectory, readTelemetryBootId })
}

test('les trois prérequis reboot sont attestés quand horloge, état durable et identité de boot sont sains', async () => {
  const prerequisites = ready()

  assert.equal(prerequisites.clockAttested, true)
  assert.equal(prerequisites.nonceRegistryDurable, true)
  assert.equal(prerequisites.postBootEvidenceValidated, true)
  assert.ok(Object.isFrozen(prerequisites))
})

test('clockAttested est fermé pour une horloge antérieure à 2020, invalide ou en échec', async () => {
  for (const now of [
    () => new Date('2019-12-31T23:59:59.000Z'),
    () => new Date('date invalide'),
    () => { throw new Error('horloge indisponible') },
    () => 'pas une date',
  ]) {
    assert.equal(ready({ now }).clockAttested, false)
  }
})

test('nonceRegistryDurable est fermé si la sonde refuse ou échoue', async () => {
  for (const probeStateDirectory of [
    () => false,
    () => { throw new Error('répertoire absent') },
    () => 'oui',
    () => undefined,
  ]) {
    assert.equal(ready({ probeStateDirectory }).nonceRegistryDurable, false)
  }
})

test('postBootEvidenceValidated est fermé si l identité de boot est illisible, invalide ou divergente', async () => {
  for (const options of [
    { readBootId: () => 'pas-un-uuid' },
    { readBootId: () => '' },
    { readBootId: () => { throw new Error('boot_id illisible') } },
    { readTelemetryBootId: () => 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    { readTelemetryBootId: () => { throw new Error('télémétrie illisible') } },
  ]) {
    assert.equal(ready(options).postBootEvidenceValidated, false)
  }
})

test('postBootEvidenceValidated accepte une baseline de télémétrie identique et refuse une baseline malformée', async () => {
  assert.equal(ready({ readTelemetryBootId: () => BOOT_ID }).postBootEvidenceValidated, true)
  assert.equal(ready({ readTelemetryBootId: () => 'télémétrie-non-uuid' }).postBootEvidenceValidated, false)
})

test('un getter en échec ne fait jamais lever la composition : il retourne false', () => {
  const prerequisites = createRebootPrerequisites({
    now: () => { throw new Error('horloge') },
    readBootId: () => { throw new Error('boot') },
    probeStateDirectory: () => { throw new Error('état') },
    readTelemetryBootId: () => { throw new Error('télémétrie') },
  })
  assert.doesNotThrow(() => {
    assert.equal(prerequisites.clockAttested, false)
    assert.equal(prerequisites.nonceRegistryDurable, false)
    assert.equal(prerequisites.postBootEvidenceValidated, false)
  })
})
