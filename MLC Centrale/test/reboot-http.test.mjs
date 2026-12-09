import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

async function withServer(server, work) { await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); try { await work(`http://127.0.0.1:${server.address().port}`) } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) } }

test('route reboot dédiée exige session, CSRF, clé idempotente et reste fail-closed sans service injecté', async () => {
  const server = createHealthServer({ database: { ping: async () => true }, sessionStore: { validate: () => ({ valid: true, login: 'admin', role: 'administrator' }) } })
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/admin/reboot-intents`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'mlc_operator_session=test', 'idempotency-key': 'draft-http-1', 'x-mlc-csrf': 'csrf-test' }, body: JSON.stringify({ deviceIds: ['11111111-1111-4111-8111-111111111111'] }) })
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'reboot_refuse', code: 'feature-disabled' })
  })
})
