import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { rebootRefusalResponse, createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try { await work(`http://127.0.0.1:${server.address().port}`) } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) }
}

async function refusalFromService(errorCode) {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'admin', role: 'administrator' }) },
    verifyCsrf: () => true,
    rebootIntentService: {
      async createDraft() { const error = new Error('refus de test'); error.code = errorCode; throw error },
      async confirm() { const error = new Error('refus de test'); error.code = errorCode; throw error },
    },
  })
  let result
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/admin/reboot-intents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'mlc_operator_session=test-session', 'idempotency-key': 'translation-1', 'x-mlc-csrf': 'csrf-test' },
      body: JSON.stringify({ deviceIds: [DEVICE_ID] }),
    })
    result = { status: response.status, body: await response.json() }
  })
  return result
}

const EXPECTED = new Map([
  ['feature-disabled', 503],
  ['reboot-runtime-not-established', 503],
  ['clock-untrusted', 503],
  ['target-digest-mismatch', 409],
  ['idempotency-conflict', 409],
  ['reboot-conflict-active', 409],
  ['confirmation-refused', 409],
  ['csrf-invalid', 403],
  ['authorization-denied', 403],
  ['device-identity-mismatch', 403],
  ['envelope-invalid', 400],
  ['reboot-dispatch-invalid', 400],
  ['post-boot-evidence-invalid', 400],
])

test('chaque code de refus reboot conserve son code et un statut HTTP stable', () => {
  for (const [code, statusCode] of EXPECTED) {
    const response = rebootRefusalResponse(code)
    assert.equal(response.statusCode, statusCode, `statut inattendu pour ${code}`)
    assert.deepEqual(response.body, { error: 'reboot_refuse', code })
  }
})

test('un code de refus inconnu reste fail-closed sans divulguer de détail', () => {
  for (const value of ['reboot_desactive', 'quelque-chose', undefined, null, 42]) {
    const response = rebootRefusalResponse(value)
    assert.equal(response.statusCode, 400)
    assert.deepEqual(response.body, { error: 'reboot_refuse', code: 'reboot-refus-inconnu' })
  }
})

test('aucun fourre-tout reboot_desactive ne subsiste dans src', () => {
  const directory = new URL('../src/', import.meta.url)
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.mjs'))) {
    const source = readFileSync(new URL(name, directory), 'utf8')
    assert.equal(source.includes('reboot_desactive'), false, `reboot_desactive encore présent dans ${name}`)
  }
})

test('MLC_REBOOT_REQUEST_INVALID est traduit en enveloppe invalide 400, jamais en refus inconnu', async () => {
  const result = await refusalFromService('MLC_REBOOT_REQUEST_INVALID')
  assert.equal(result.status, 400)
  assert.deepEqual(result.body, { error: 'reboot_refuse', code: 'envelope-invalid' })
})

test('MLC_REBOOT_UNAVAILABLE est traduit en runtime non établi 503, jamais en refus inconnu', async () => {
  const result = await refusalFromService('MLC_REBOOT_UNAVAILABLE')
  assert.equal(result.status, 503)
  assert.deepEqual(result.body, { error: 'reboot_refuse', code: 'reboot-runtime-not-established' })
})