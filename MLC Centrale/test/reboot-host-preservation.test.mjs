import test from 'node:test'
import assert from 'node:assert/strict'
import { createEnrollmentRepository } from '../src/enrollment-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const identity = { serialHex: 'a'.repeat(16), publicKeySha256: 'b'.repeat(64), subjectAltName: `URI:urn:mlc:device:${deviceId}` }
test('la mise à jour transmet seulement l’hôte, jamais une destination ou des credentials', async () => {
  const calls = []
  const client = { async connect() {}, async end() {}, async query(sql, params) { calls.push({ sql, params }); return { rowCount: 1 } } }
  const repo = createEnrollmentRepository({ databaseUrl: 'postgresql://test@localhost/test', createClient: () => client })
  assert.equal(await repo.updateRebootHost({ deviceId, host: '10.2.3.4', identity }), true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].params, [deviceId, '10.2.3.4', identity.serialHex, identity.publicKeySha256, identity.subjectAltName])
  assert.doesNotMatch(calls[0].sql, /bearer_token/i)
  assert.match(calls[0].sql, /regexp_replace/i)
})
