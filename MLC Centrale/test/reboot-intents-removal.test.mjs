import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createHealthServer } from '../src/http-server.mjs'

// Chantier 2 : la voie reboot-intents (brouillon -> confirmation -> poll
// dédié) est abandonnée au profit du push unique Centrale -> ServerCOM.
// Ce fichier fige le contrat de retrait : modules supprimés, aucune référence
// résiduelle, routes admin disparues, migration de destruction idempotente.

const srcDirectory = new URL('../src/', import.meta.url)
const migrationsDirectory = new URL('../migrations/', import.meta.url)

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('les modules de la voie reboot-intents ont été retirés du code source', () => {
  for (const name of [
    'reboot-intent-service.mjs',
    'reboot-intent-repository.mjs',
    'reboot-dedicated-flow.mjs',
    'reboot-feature.mjs',
    'reboot-runtime-prerequisites.mjs',
  ]) {
    assert.equal(existsSync(new URL(name, srcDirectory)), false, `${name} doit être supprimé`)
  }
})

test('aucun module src ne référence plus reboot_intents ni la voie reboot-intents', () => {
  const offenders = []
  for (const name of readdirSync(srcDirectory).filter((entry) => entry.endsWith('.mjs'))) {
    const source = readFileSync(new URL(name, srcDirectory), 'utf8')
    if (/reboot_intents/.test(source)) offenders.push(`${name}: reboot_intents`)
    if (/\/api\/admin\/reboot-intents/.test(source)) offenders.push(`${name}: /api/admin/reboot-intents`)
    if (/rebootDedicatedFlow|rebootIntentService|rebootIntentRepository|rebootRuntimePrerequisites/.test(source)) {
      offenders.push(`${name}: composition de la voie intents`)
    }
  }
  assert.deepEqual(offenders, [])
})

test('les routes admin reboot-intents répondent 404 : elles ne sont plus servies', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'admin', role: 'administrator' }) },
    verifyCsrf: () => true,
  })
  const intentId = '22222222-2222-4222-8222-222222222222'
  await withServer(server, async (baseUrl) => {
    const draft = await fetch(`${baseUrl}/api/admin/reboot-intents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'mlc_operator_session=jeton', 'idempotency-key': 'draft-1', 'x-mlc-csrf': 'csrf' },
      body: JSON.stringify({ deviceIds: ['11111111-1111-4111-8111-111111111111'] }),
    })
    assert.equal(draft.status, 404)
    const status = await fetch(`${baseUrl}/api/admin/reboot-intents/${intentId}`, {
      headers: { cookie: 'mlc_operator_session=jeton' },
    })
    assert.equal(status.status, 404)
    const confirm = await fetch(`${baseUrl}/api/admin/reboot-intents/${intentId}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'mlc_operator_session=jeton', 'idempotency-key': 'confirm-1', 'x-mlc-csrf': 'csrf' },
      body: JSON.stringify({ targetDigest: 'a'.repeat(64) }),
    })
    assert.equal(confirm.status, 404)
  })
})

test('la migration 012 droppe les trois tables dans l’ordre des contraintes, de façon idempotente', () => {
  const path = new URL('012_reboot_intents_drop.sql', migrationsDirectory)
  assert.equal(existsSync(path), true, '012_reboot_intents_drop.sql doit exister')
  const sql = readFileSync(path, 'utf8')
  const targets = sql.indexOf('DROP TABLE IF EXISTS reboot_intent_targets')
  const intents = sql.indexOf('DROP TABLE IF EXISTS reboot_intents')
  const gate = sql.indexOf('DROP TABLE IF EXISTS reboot_dispatch_gate')
  assert.ok(targets >= 0, 'la table enfant reboot_intent_targets doit être droppée')
  assert.ok(intents >= 0, 'la table reboot_intents doit être droppée')
  assert.ok(gate >= 0, 'la table reboot_dispatch_gate doit être droppée')
  assert.ok(targets < intents, 'la table enfant doit être droppée avant son parent')
  assert.doesNotMatch(sql, /DROP TABLE reboot_/i, 'chaque DROP doit être gardé par IF EXISTS')
})
